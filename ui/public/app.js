
// Why: Before installFetchDedup: wrapped after it, fetch loses dedupInvalidate and lists stay outdated.
const sessionGuard = installSessionGuard();
const state = {
  ws: null,
  wsReady: false,
  selectedRunId: '',   // focused pipeline for #running/<runId>; '' === Overview (transient, not persisted)
  helloSubscribed: new Set(), // runIds we've already sent a backfill subscribe for this socket
  projectDir: '',
  projects: [], // saved {name, path, exists} registry, loaded from /api/projects
  config: { steps: {}, customModels: [] }, // per-project model/effort selections
  models: [], // predefined + custom, from /api/config
  efforts: [], // effort levels, from /api/config
  // Sub-agent model policy vocabulary, from /api/config. A FIXED alias enum (the
  // CLI's Task tool refuses catalog ids), not a slice of `models`.
  subagentModels: ['sonnet', 'opus', 'fable', 'auto', 'inherit'],
  workflowId: DEFAULT_WORKFLOW_ID, // currently selected workflow in New Pipeline
  guardrailsId: null, // the guardrail set the next run applies; null until the list names the install default
  guardrailsDefault: 'normal', // the install's default set, from GET /api/guardrails (Normal on a fresh install)
  mcpOptOut: [], // New Pipeline › MCP servers: the '<setId>|<serverId>' memberships the next run opts out of
  mcpPreview: null, // POST /api/mcp/preview for the selected target, or null (control hidden)
  memoryScope: 'global', // Memory defragment only: the scope the next run restructures
  engine: 'claude', // New pipeline: who runs the agent nodes, per run, never remembered
  runDefaults: null,
  engineTouched: false,
  execEnv: 'local',          // New pipeline: where the run executes (docs/e2b.md); per run, never remembered
  execEnvDefault: 'local',   // GET /api/run-defaults' execEnv: the saved default (runExecEnvDefault says if it applies)
  execEnvTouched: false,
  presets: [],    // GET /api/presets (run presets, #712)
  rerun: null,    // Rerun: { runId, label, setup, broken[], modified, applying } while the form holds an earlier run's setup (no preset id, no chip)
  preset: null,   // the applied preset: { id, name, scope, setup, modified, applying, broken[] } — preset mode
  askLink: null,  // 05-6: { threadId, cardId } of the chat card whose Advanced filled this visit of New run; Start sends it
  presetWorkflowNames: null,   // { id: name } from GET /api/workflows for preset summaries (run-presets-names.mjs); null = unknown
  guardrailSets: [], // GET /api/guardrails cache for the picker + hint
  agents: {}, // registry { [key]: AgentMeta }, lazily loaded from /api/agents
  workflowCache: {}, // { [id]: WorkflowTemplate } from GET /api/workflows/:id
  stepDefaults: {}, // { [key]: { fanOut } } sidecar defaults from /api/config steps
  scriptsList: [],   // GET /api/scripts cache; dropped on every scripts-changed frame
  runGroups: [],     // GET /api/run-groups: Shaper features and user groups for the Runs list (D10)
  runGroupsLoaded: false, // set by loadRunGroups on every outcome: runGroups starts as [], so it cannot say "loaded"
  ghAvailable: false,// gh CLI availability, from the last /api/history load
  adoAvailable: false,// a REST PR host has a credential: prHosts.azure, prHosts.bitbucket or prHosts["bitbucket-server"] (D10), same source

  // --- Workspaces ---
  workspaces: [],            // GET /api/workspaces read-model
  selectedWorkspaceId: '',   // '' === none; set ONLY in workspace target mode
  wsHumanInLoop: true,       // D-W1: Auto's Human in the loop on a workspace target — per run, never stored
  runTarget: 'project',      // 'project' | 'workspace' — New Pipeline target toggle
  sync: freshSyncState(),    // #527: the source branch's sync state on New run (branch-sync.mjs#freshSyncState)
  syncChips: {},             // #527: projectKey -> SyncBlock, from GET /api/sync/projects
  // --- Creation wizard (ephemeral; reset on wizard entry and exit) ---
  wizard: { name: '', selectedPaths: [], starting: false, imports: [], importing: false },
  // --- Pluggable task sources (New Pipeline) ---
  pluginSources: [],        // GET /api/sources entries with type:'plugin'
  activePluginSource: null, // selected plugin source | null (legacy prompt/markdown)
  // The profile the active source resolved to for the selected project /
  // workspace (multiProfile sources only; null otherwise). Submitted with the
  // run so the pipeline records WHICH instance the task came from.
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
  MEMORY_DEFRAG_WORKFLOW_ID, MEMORY_DEFRAG_WORKFLOW_NAME, capabilitiesOf,
} from '../../src/shared/workflow-capabilities.mjs';
import { openQuestion } from '../../src/shared/run-status.mjs';
import { fmtUsd, fmtUsd4, fmtDuration } from '../../src/shared/format.mjs';
import { escapeHtml } from '../../src/shared/html.mjs';
import { countNeedsYou } from './runs-list.mjs';
import { setNumeral, stepRunMs } from './run-overview.mjs';
// The memory view's history list is `renderMemoryHistory`: "History" alone names the saved runs here.
import { patchRunRefs } from './memory-view.mjs';
import { createScriptsController, nextCopyKey } from './scripts-view.mjs';
import { renderShipItStrip, shipItTryState, renderRunningActionRows, historyActionBadges, withPort } from './actions-view.mjs';
import { editorFieldEl, renderProjectActionsEditor, renderStackEditor } from './actions-config-view.mjs';
import { createConnectorLayers } from './mcp-servers/connectors-layers.mjs';
import { createMcpView, parseMcpParam } from './mcp-view.mjs';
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
// Changes is parked. To turn it on, import createChangesKind from ui/public/tool-changes.mjs in app.js and register it with toolKinds.
// It is parked because in a chat it diffed only the project's checkout, not the chat's runs or PRs, which read as "no changes"
// beside a PR full of them. Its route (GET /api/tools/changes) stays.
import { createBrowserKind, readRecentUrls, classifyUrl } from './tool-browser.mjs';
import { createFrameVerdicts } from './frame-verdicts.mjs';
import { notify, dismissSubject, projectSubject, withButton, fieldError, clearFieldErrors, cardAlert, trackDirty, splitMessage } from './feedback.mjs';
import { watchDialogEdges } from './dialog-layout.mjs';
import { setEngineLocks, applyEngineLocks } from './engine-locks.mjs';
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
import { personInitials, describeAccount, paintAccountCorner, paintIdentityCard, renderSpendCard, paintAwayRow, paintAppearanceIcon } from './account-menu.mjs';
import { usageModel, ringParts, paintUsageRings, paintUsageRow, renderUsageMenu } from './usage-view.mjs';
import { createComposer, isReservedWorkflowId, isBuiltinWorkflow } from './graph/composer.mjs';
import { createWorkflowsShell, toSpawnEntry } from './workflows/shell.mjs';
import { createLibrary } from './workflows/library.mjs';
import { createChatDock } from './workflows/chat-dock.mjs';
import { createWorkflowVersions, workflowVersionsApi, workflowCanHaveVersions } from './workflows/versions-app.mjs';
import { createWorkflowTests } from './workflows/tests-app.mjs';
import { mintId } from '../../src/shared/graph/template.mjs';
// mountStaticGraph is NOT imported here: the New-Pipeline workflow picker is a
// bare <select> with no preview host on this branch (the v1 read-only mini-graph
// lived in the composer's saved list, retired in P5 Task 8). P6's Running list is
// its first caller.
import { portsFnFor } from '../../src/shared/graph/ports.mjs';
import { indexByKey } from '../../src/shared/graph/agent-meta.mjs';
import { coerceDraftIcon } from '../../src/shared/graph/agent-icon.mjs';
import { renderMarkdown as renderArtifactMarkdown } from './artifacts/render.mjs';
// Pinpoint (#669): act on selected text in the chat, run artifacts and the Diff tab.
import { createPinpoint } from './pinpoint.mjs';
import { resolveNodeTunables, pruneNodeSelection } from './node-tunables.mjs';
// Team policy (team-policy design §11): the Projects cell, the enable dialog, the page (read +
// edit), the workspace line, the Settings readout, the New pipeline notes, the Plugins strip.
import { renderProjectTpChip } from './team-policy-view.mjs';
import { renderProjectTmChip, renderEnableDialogBody } from './team-metrics-surfaces.mjs';
import { createHowItWorks } from './how-it-works/how-it-works.mjs';
import { paintVersionStatusInto, paintUpdateMarkerInto } from './about-links.mjs';
import { createUpdateUi } from './update-view.mjs';
import { renderReasonOptions, renderOptIns, previewText, reportBlobParts, REPORT_PREVIEW_DEBOUNCE_MS } from './report-run.mjs';
import { openScheduleSheet, closeScheduleSheet } from './schedule-sheet.mjs';
import { openScheduleDialog, closeScheduleDialog } from './scheduled-runs/schedule-dialog.mjs';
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
import { renderAutomations, renderAutomationsOverview } from './automations-view.mjs';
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
import { createSettingsView, paintMemoryModelLink } from './settings/settings-page.mjs';
import { createInfoTips } from './settings/info-tips.mjs';
import { createLookSettings } from './settings/look.mjs';
import { testFlow, testModelRow } from './models/model-lists.mjs';
import { createModelsView } from './models/models-page.mjs';
import { createPresets } from './run-presets/presets.mjs';
import { createGuides } from './getting-started/guides.mjs';
import { createDiffTab } from './history/diff-tab.mjs';
import { createQuestionPanel } from './runs/question-panel.mjs';
import { appendLog, createLogPane, flashLabel } from './runs/log-pane.mjs';
import { createHistoryCache } from './history/history-cache.mjs';
import { ACK_RUNS_KEY, createRunStore } from './runs/run-store.mjs';
import { createParkedCopies } from './runs/parked-copies.mjs';
import {
  $, $$, coalesce, COMMENT_POKE_MS, estTitle, mcpApi, oneWrite, pluginApi, projectName, reportStatus, runScopeQuery, testHookInt, viewApi,
} from './page-util.mjs';
import { createMemoryControllers, safeDecode } from './settings/memory-controllers.mjs';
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

// With site data blocked, Chrome throws SecurityError on merely reading `localStorage`. Every bare `localStorage` in
// this module resolves here: the browser's storage, else an in-memory stand-in, so the page boots and forgets on reload.
const localStorage = (() => {
  try { const s = globalThis.localStorage; if (s) return s; } catch { /* blocked */ }
  const m = new Map();
  return { getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null), setItem: (k, v) => { m.set(String(k), String(v)); },
    removeItem: (k) => { m.delete(String(k)); }, clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
})();

// Concurrent GETs of the shared read-only lists (projects, workflows, guardrails, workspaces, run defaults) share one
// request: every view that needs one asks on its own, and on a Windows server each answer costs git spawns.
installFetchDedup(window);

const diffHljsLoader = window.__worcaTestHooks?.hljsLoader ?? createHljsLoader();

// Machine-wide tag dimensions (GET /api/tag-dimensions with no target): one cached loader (15 s with an
// in-flight dedupe, like loadTpScopes), shared by Statistics, the Runs list and Team metrics. Declared
// up here, above any paint that can run during module evaluation.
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

// One markdown pipeline for the whole page — Ask answers AND diff-comment bodies
// (D15): marked + DOMPurify from the vendor routes, the test hook first. This is
// the exact loader the Ask panel construction used to build inline; it is hoisted
// so the comment layer can share it, and createAskPanel now receives it by name.
const loadAskMarkdown = window.__worcaTestHooks?.askMarkdown
  ?? (() => Promise.all([import('/vendor/marked/marked.esm.js'), import('/vendor/dompurify/purify.es.mjs')])
    .then(([m, d]) => ({ marked: m.marked, createDOMPurify: d.default })));
const hdMarkdown = createMarkdownRenderer({ doc: document, load: loadAskMarkdown, hljsLoader: diffHljsLoader });

// Bind markdown-by-contract text (a workspace description, an edit preview, a task
// body) into `el`: rendered through the page's sanitized pipeline when the bundle is
// ready, the same words as plain text otherwise. The document class rides only on a
// rendered body, so the plain fallback keeps the host's own pre-like look. Returns
// true when it rendered; callers that paint before the bundle is ready repaint once
// bindMarkdownReady resolves.
function bindMarkdown(el, text) {
  const out = hdMarkdown.isReady() ? hdMarkdown.render(text) : { kind: 'plain' };
  el.classList.toggle('artifact-markdown', out.kind === 'md');
  if (out.kind === 'md') { el.replaceChildren(out.frag); void hdMarkdown.highlight(el); }
  else el.textContent = String(text ?? '');
  return out.kind === 'md';
}
// Kick the lazy bundle for a surface that binds markdown; resolves true once it can
// render (immediately when it already can), false when it failed to load.
function bindMarkdownReady() {
  if (hdMarkdown.isReady()) return Promise.resolve(true);
  if (hdMarkdown.isFailed()) return Promise.resolve(false);
  return hdMarkdown.ensure();
}
// The renderer as the injectable seam a pure module takes (source-pane.mjs).
const pageMarkdown = (text) => (hdMarkdown.isReady() ? hdMarkdown.render(text) : { kind: 'plain' });

// Pinpoint (#669): one selection controller for the page. Created at load, so its window key handler runs ahead of
// the artifact viewer's (added when a popup opens).
const pinpoint = createPinpoint({ doc: document, win: window, fetch: (u, o) => fetch(u, o) });
/** Pinpoint's "to the chat" from outside it: the quote chip and the text in the composer, not sent (R3). */
const pinpointDraft = (quote, text) => openChat({ text, quote });

// Every frame-driven refresh of the run groups goes through here (a run finish sends pipelines-changed,
// schedules-changed, run-groups-changed and round-changed close together): loadRunGroups keeps one request in flight
// and one follow-up at most. Calls a person waits on call loadRunGroups themselves.
function gatherRunGroups() { void loadRunGroups(); }
let activityMenu = null;       // the top bar's Activity (activity-menu.mjs) — assigned beside New run; updateNavCounts uses activityMenu?.
// The open Design builds Activity lists (design/activity.mjs), from hello's list and the design-build frames. A build
// first met in a frame reads "Design" until its title loads (asked once; a 404 or a bad body keeps "Design").
const designActivity = createDesignActivity({
  loadTitle: async (id) => (await safeJson(await fetch(`/api/design/${encodeURIComponent(id)}`))).design?.title,
  onChange: () => updateNavCounts(),
});
let awayScreensaver = null;    // the away screensaver easter egg (away-screensaver.mjs) — assigned beside Activity; timerTick uses awayScreensaver?.
let terminalTool = null;   // the Terminal tool (issues 573, 1064) — assigned by the boot mount; seams use terminalTool?.
let toolPanel = null;      // the tool panel (issue 1064) — assigned by the boot mount; seams use toolPanel?.
let toolMirror = null;      // the tool panel's server mirror (issue 1064 slice 3) — assigned by the boot mount
// Engine readiness (GET /api/engines): which engines a usage-limit pause offers. Fetched on demand, refreshed after
// 60 s. null until an answer with an `engines` array arrives — then usageLimitSwitches offers every other engine.
// Every caller's onLoad runs when the answer lands (banner, history bar). A failed or engines-less answer is cached
// for the same 60 s, so a repaint loop never turns into a request loop. Up here, above every painter: painters can
// run before a later `let` line is reached (TDZ). Its second reader is the model pickers (models/model-columns.mjs):
// their status words and broker locks read the raw rows through readyEngineRows, kept from the same answer.
let engineReady = null; let engineReadyAt = 0; let engineReadyLoading = null; const engineReadyWaiters = new Set();
let engineReadyRows = null;   // the raw GET /api/engines rows: null until an answer with an `engines` array
function readyEngines(onLoad) {
  if (Date.now() - engineReadyAt < 60_000) return engineReady;
  if (typeof onLoad === 'function') engineReadyWaiters.add(onLoad);
  if (!engineReadyLoading) {
    engineReadyLoading = fetch('/api/engines').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((d) => {
      engineReady = Array.isArray(d?.engines) ? d.engines.filter((e) => e.ready).map((e) => e.name) : null;   // null: offer all
      engineReadyRows = Array.isArray(d?.engines) ? d.engines : null;
      engineReadyAt = Date.now();
      setEngineLocks(d?.engines); applyEngineLocks();
      const waiters = [...engineReadyWaiters]; engineReadyWaiters.clear();
      for (const w of waiters) { try { w(); } catch { /* one painter must not stop the others */ } }
    }).finally(() => { engineReadyLoading = null; });
  }
  return engineReady;
}
/** The readiness rows ({ name, label, ready, reason, broker? }) for the model pickers, in readyEngines' style: rows or
 *  null, and onLoad runs when a fetch it started lands. */
function readyEngineRows(onLoad) {
  readyEngines(onLoad);
  return engineReadyRows;
}
/** The Models view with Add model on `engine`'s sign-in. OpenCode lists its own models, so it opens at that list;
 *  every other sign-in opens at step 1 with the harness picked. A model added there goes back to the page that asked
 *  (the chat, a run card, a workflow); a dialog closed without one stays in Models. */
function addModelOn(engine, { onAdded = null } = {}) {
  const back = { hash: location.hash.replace(/^#/, '') || 'chat', onAdded };
  mvState.openEditorOnLoad = engine === 'opencode' || engine === 'gemini' ? { step: 2, where: 'signin', engine, back } : { where: 'signin', engine, back };
  showView('models');
}
/** Back to the page a picker's Add model came from, its `onAdded` told the ids that landed (the chat picks one). */
function returnAfterAdd(back, ids) {
  location.hash = back.hash;
  if (typeof back.onAdded === 'function' && ids.length) {
    try { void Promise.resolve(back.onAdded(ids)).catch(() => { /* the page's own trouble */ }); } catch { /* the page's own trouble */ }
  }
}
/** Readiness only matters to a usage-limit pause an engine hit: any other run never asks. */
const readyFor = (pause, onLoad) => (pause?.reason === 'usage_limit' && pause?.limitEngine ? readyEngines(onLoad) : null);

const views = $$('.view');
// Old addresses keep working. The hashchange listener DROPS a view it does not know
// and parseSettingsParam reads an unknown tab as General, so without this map a
// bookmark or an old in-app link would do nothing, or land on the wrong page. Each
// old prefix maps to the address it means now; the rest of the path rides along
// (#guardrails/<id> -> #settings/guardrails/<id>).
const MOVED_ROUTES = Object.freeze({
  plugins: 'marketplace',                 // top-level views from before Settings had tabs
  guardrails: 'settings/guardrails',
  'settings/plugins': 'marketplace',      // Settings tabs that became pages of their own
  'settings/mcp': 'connectors',
  'settings/models': 'models',
  'settings/providers': 'models/providers',
  providers: 'models/providers',          // the Providers page became the Models page's third tab
  // The Workflows view took over the Workflow Composer, the Agents page, the Scripts page and the
  // agent wizard (2026-10 redesign); their addresses (and Ask's #scripts/<key> links) land inside it.
  composer: 'workflows',
  agents: 'workflows/agents',
  scripts: 'workflows/scripts',
  'agent-create': 'workflows/agents/new',
});

// ── The pages ───────────────────────────────────────────────────────────────
// One row per page (router.mjs says when each part runs). A dialog, a popover or a listener a page puts outside its own
// section is closed in its `leave`, or it floats over the next page.
const leaving = (name, fn) => (next, nextParam) => { if (next !== name) fn(next, nextParam); };
const VIEWS = {
  chat: {
    leave: leaving('chat', () => chatPage.leave()),
    enter: (param, prev) => enterChatView(param, prev),
  },
  new: { leave: leaving('new', () => newRunForm.leave()), enter: (param, prev) => newRunForm.enter(param, prev) },
  runs: { enter: (param, prev) => enterRuns(prev) },
  running: {
    // Moving between the three Runs routes swaps the pane at once; going back to the bare
    // list (#runs) slides the detail away in the narrow layout and hands focus back to its
    // row (close*Detail force `instant` side by side). Leaving Runs hides the whole section,
    // so there the close is instant (spec §5.1): leaving must not park it mid-slide.
    //
    // closeStopModal() is called HERE and not from closeRunDetail, whose teardown
    // sits below a `detail-open` early return. A route change away from the live run is
    // the moment to drop it — #stop-modal is a top-level `position:fixed;inset:0` overlay
    // that owns Escape while it is up, so leaving with one up would float it over
    // the next view. Same class of guard as the guardrail wizard and info-tip (settings).
    leave: leaving('running', (next) => {
      closeStopModal();
      closeRunDetail({ instant: next !== 'runs' });
    }),
    enter: (param, prev) => enterRuns(prev, (entering) => {
        routeRunDetail(param, { instant: entering });
        // Opening a run's detail page acknowledges it (linger → drops on next render).
        // ONLY a finished run: opening a still-live run must NOT pre-acknowledge, or
        // its later linger is suppressed (markLingering no-ops on acknowledged) and it
        // skips straight to its saved row. The acknowledge happens when the user
        // opens the lingering row AFTER it finishes.
        if (state.selectedRunId) {
          const sr = runs.get(state.selectedRunId);
          // A paused run is _finished but NOT a result to acknowledge — opening it to
          // Resume must not drop it from the live rows.
          if (sr && !isPaused(sr) && (sr._finished || isTerminalStatus(sr.status))) acknowledgeRun(state.selectedRunId);
        }
    }),
  },
  history: {
    leave: leaving('history', (next) => closeHistDetail({ instant: next !== 'runs' })),
    enter: (param, prev) => enterRuns(prev, (entering) => routeHistoryDetail(param, { instant: entering })),
  },
  group: {
    // Run 3 (D2): the group page's pane, the same way.
    leave: leaving('group', (next) => closeGroupPane({ instant: next !== 'runs' })),
    enter: (param, prev) => enterRuns(prev, () => {
      const [rawId, tab = 'runs'] = String(param).split('/');
      openGroupPane('group', decodeURIComponent(rawId), tab);
    }),
  },
  schedules: {
    enter(param) {
      // #schedules/t:<id> and /s:<id> open one row; the old tab links (once, repeating, activity) land on the page, and
      // activity goes to Done. Run groups too: the page draws run sequences from state.runGroups.
      const r = parseScheduleParam(param);
      if (r.legacy) window.history.replaceState(null, '', '#schedules');
      schedulesView.show(r);
      void Promise.all([withWorkspaces(), loadRunGroups()]).then(() => schedulesView.load());
    },
  },
  stats: { enter: () => loadStatsView() },
  'team-metrics': {
    enter(param, prevView) {
      // #team-metrics/timeline opens the Timeline tab. Switching tabs inside the page only repaints:
      // the records are the same, so there is nothing to fetch again.
      tmState.tab = param === 'timeline' ? 'timeline' : 'overview';
      if (prevView === 'team-metrics' && tmState.data) { closeTlPopover(); applyTmTab(); if (tmState.tab === 'overview') renderTeamMetrics(); }
      else loadTeamMetricsView();
    },
    otherwise: () => closeTlPopover(),
  },
  'team-policy': { enter: (param) => loadTeamPolicyView(param) },
  requirements: {
    enter: (param) => { void requirementsView.show(param); },
    // Why: Not in `leave`: the page still shows then, and its open phone sheet would keep the whole app inert.
    otherwise: () => requirementsView.leave(),   // the Feature chat phone sheet and an export dialog make the page inert; leaving the view puts it back
  },
  design: {
    enter: (param) => { void designView.show(param); },
    otherwise: () => designView.leave(),
  },
  workflows: {
    // Unbind the composer's keyboard and cancel any live gesture
    // so Delete/arrows/⌘Z can never edit the graph from another view.
    leave: leaving('workflows', () => workflowsExit()),
    enter: (param, prev) => { void enterWorkflowsView(param, prev); },
  },
  workspaces: {
    leave: leaving('workspaces', () => closeWsDetail({ instant: true })),
    enter(param, prevView) {
      setWsMsg('');
      // A view entry refetches the list and then routes the page half of the hash; an in-view hop
      // (list <-> page, tab <-> tab) only routes — the Projects arm below does the same.
      if (prevView !== 'workspaces') void loadWorkspacesView();
      else routeWsDetail(param);
    },
  },
  'workspace-create': {
    // Leaving the wizard resets it (a scan, once started, is a run on Running — nothing to abort).
    leave: leaving('workspace-create', () => resetWizard()),
    enter: () => enterWizard(),
  },
  projects: {
    // Same for the Projects track: leaving must not park a project page mid-slide behind the next
    // view, and its Memory controller must not outlive the view.
    leave: leaving('projects', () => closeProjDetail({ instant: true })),
    enter(param, prevView) {
      // A route entry starts clean: a previous "not registered here" error must not linger (a
      // projects-changed rebuild calls refreshProjectsPage directly and keeps the message).
      setProjectsMsg('');
      // A view entry refetches the registry and then routes the page half of the hash; an in-view
      // hop (list <-> page, tab <-> tab, a controller's route echo) only routes — the History arm
      // above skips its reload on hops for the same reason.
      if (prevView !== 'projects') void loadProjectsView();   // routes the LIVE hash after its fetch
      else routeProjectDetail(param);
    },
  },
  settings: {
    // Settings is tabbed, so its two body-level overlays must be torn down on a TAB
    // switch as well as on a view switch: neither the guardrail wizard (#plugin-modal)
    // nor the info-tip bubble lives inside a [data-view] or a .settings-pane, so
    // nothing auto-hides them and a stale one would float over the next tab.
    // nextTab is null when we are leaving the view entirely, which never
    // equals the tab on screen — so the view exit is covered by the same test.
    leave(next, nextParam) {
      const nextTab = next === 'settings' ? parseSettingsParam(nextParam)[0] : null;
      const tab = router.currentSettingsTab;
      if (nextTab === tab) return;
      hideInfoTip();
      if (tab === 'guardrails' && grvState.wizard) {
        grvState.wizard = null; grvState.editing = null; closePluginModal();
      }
      // The Memory controller owns two delegated listeners and a painted host; a tab switch tears it
      // down so the next entry mounts a fresh one (and a stray frame paints nothing).
      if (tab === 'memory' && memoryControllers.memoryTabCtl) { memoryControllers.memoryTabCtl.destroy(); memoryControllers.memoryTabCtl = null; }
    },
    enter: (param) => showSettingsTab(param),
  },
  // The Add-ons pages were Settings tabs, and their leave-guards came with them: the info-tip
  // bubble lives on <body>, so nothing hides it with the page.
  marketplace: {
    leave: leaving('marketplace', () => hideInfoTip()),
    enter: (param, prev) => enterMarketplace(param, prev),
  },
  connectors: {
    // Connectors' pickers, forms and confirms open in the shared Marketplace layers, which live outside the page.
    leave: leaving('connectors', () => {
      hideInfoTip();
      closePluginModal();   // the requirements strip opens #plugin-modal from this page
      if (connectorLayers) { connectorLayers.modal.close(); connectorLayers.sheet.close(); }
    }),
    enter: (param) => { void showConnectors(param); },
  },
  models: {
    leave: leaving('models', () => hideInfoTip()),
    enter: (param, prev) => modelsPage.show(param, prev),
  },
};

/** The four Runs routes (#runs, #running/…, #history/…, #group/…) share the page: `open` puts one of them in the pane. */
function enterRuns(prevView, open) {
  const entering = !RUNS_VIEWS.has(prevView);
  // The section is visible now (the toggle above): measure before anything opens, so the
  // first open on a narrow window already knows it is in the slide (focus, inert).
  if (entering) measureRunsLayout();
  if (entering) {
    // No refetch on in-page hops (list <-> run <-> saved run): a reload re-runs PR
    // enrichment and blanks resolved PR words mid-navigation (was the History rule).
    loadHistoryView();
    // The open run's Group row reads the chains too (a Run-after chain is a group, runs redesign slice 4 D18).
    void withWorkspaces().then(() => schedulesView.load()).then(() => { sharedHead.routeChainsSettled = true; if (inRunsView()) { paintRunsList(); repaintOpenRunGroupLine(); } repaintLimitNotices(); paintGroupPageNow(); });
  }
  open?.(entering);
  paintRunsList();
  syncRunsPane();
}

const router = createRouter({
  win: window, doc: document, views, navLinks: $$('.nav button[data-nav], #acct-settings'), movedRoutes: MOVED_ROUTES, table: VIEWS,
  deps: {
    flagOn,
    routeAsked(name) {
      if (name !== 'new' || !newRunForm.newPipelinePrefill) state.pinWorkflowId = null;   // U-T4: Run it once's pin lasts only for that New run (a hand-off sets it again)
    },
    // #runs with nothing selected: reopen the run the pane showed last (D6) — on the way in
    // from another page, and always when the list stands beside the pane. Inside the page in
    // the narrow slide layout, #runs IS the list (the back button), so it never restores there.
    // A caller that asked for the list itself ("Show in Runs", a bounce off a dead run) set
    // runsUi.skipRestore (goRunsList / bounceUnknownRun). It holds while the route stays the bare
    // list, so a repeated #runs route (a hashchange echo, a Runs nav click on #runs) keeps
    // showing the list, and any other route clears it.
    runToReopen(name, param) {
      if (name === 'runs' && !param) {
        if (!runsUi.skipRestore && (!RUNS_VIEWS.has(router.currentShownView) || runsLayout() === 'split')) {
          const want = rememberedRunHash();
          if (want) {
            runsUi.restored = want;   // reconcileLastRun leaves this page if both lists say its run is gone
            return want;
          }
        }
        runsUi.restored = '';   // the list itself shows: a run opened from it is the person's own route
      } else {
        runsUi.skipRestore = false;
        if ((param ? `${name}/${param}` : name) !== runsUi.restored) runsUi.restored = '';   // the restore's own re-entry keeps it
      }
      return '';
    },
    beforeLeave(name) {
      if (name === 'projects' || name === 'new') void refreshGit();
      // #report-modal is a top-level `position:fixed;inset:0` overlay that owns Escape while
      // it is up — the same class as #stop-modal (the running row). Leaving the view with one
      // up would float a dialog for a run the user has navigated away from over the next
      // view, and its pending debounce could still POST /report for that run.
      // Unconditional and first: closeReportModal is a no-op when nothing is open.
      closeReportModal();
    },
    beforeShown(name, prevView) {
      if (name !== 'new') newRunForm.newPipelinePrefill = null;   // a prefill (a Rerun, an Ask handoff) is for the New run it opened, not a later visit
      // The schedule sheet, the schedule dialog and the Start menu are body-level overlays of the view that opened them.
      if (prevView !== name) { closeScheduleSheet(); closeScheduleDialog(); closeStartMenu(); }
    },
    pageChanged(name, param) {
      searchUnlock.routed(name, param);
      paintLevelBanner();
      // The guide re-derives its hop on a tick, so it is told here — before a view's
      // own loader runs — and never misses a switch because a loader threw.
      onboardingViewChanged(name);
      if (toolPanel) toolPanel.onContextChange();
      // Focus selection lives only while on the Running view.
      state.selectedRunId = (name === 'running') ? runDetailParts(param).runId : '';
    },
    addressSet(name, hash) { if (name !== 'workflows') wfvReturn = hash; },
    refreshAllCounts: () => refreshAllCounts(),
    paintTopnavTitle: (name) => paintTopnavTitle(name),
    isDesignRoute: (name, param) => isDesignRoute(name, param),
    syncHowItWorks: (area) => howItWorks.syncRoute(area),
    closeMenus() {
      setMobileNavOpen(false);   // any route (a drawer tap, back/forward, a deep link) puts the drawer away
      // Any route puts the Actions flyout away (a click inside it already did).
      sideActionsFlyout?.close();
      acctFly.close();           // ...and the account menu (Settings, Details, Raise limit, Free requests)
    },
    syncAskSide: (name) => syncAskSide(name),
    paintSearchPlaceholder: () => paintSearchPlaceholder(),
  },
});
const { showView, parseHash, currentView, inRunsView, repaintChatNav } = router;

// ---------------------------------------------------------------------------
// Log window
// ---------------------------------------------------------------------------
const MAX_LOG_LINES = testHookInt('maxLogLines', 4000);

// How one file's diff is drawn (diff-pane.mjs) on every page: the rows one window connects, so a 250k-row generated
// diff cannot mint a million nodes at once while every hidden row stays one click away, and the parser's size cap
// (the server's diff-anchor keeps the exported one).
const DIFF_BODY = { windowLines: testHookInt('diffWindowLines', 5_000), maxCodeUnits: testHookInt('maxSectionCodeUnits', MAX_FILE_SECTION_CODE_UNITS) };

/** The Jobs block each address word opens: the blocks' own words, and the old card addresses (also under jobs/). */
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
  memoryScopeRow: $('#memory-scope-row'),
  memoryScopeSeg: $('#memory-scope-seg'),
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

  // Target selector (New Pipeline)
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

  // Workspaces management view
  wsCreateBtn: $('#ws-create-btn'),
  wsHowtoBtn: $('#ws-howto-btn'),
  wsMsg: $('#ws-msg'),
  wsList: $('#ws-list'),
  wsShell: $('#ws-shell'),
  wsDetail: $('#ws-detail'),

  // Wizard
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
  screensaverOn: $('#screensaverOn'),
  screensaverAfter: $('#screensaverAfter'),
  screensaverAfterRow: $('#screensaverAfterRow'),
  settingsProjectsRoot: $('#settingsProjectsRoot'),
  settingsProjectsRootBrowse: $('#settingsProjectsRootBrowse'),
  settingsSave: $('#settingsSave'),
  settingsReset: $('#settingsReset'),

  // Settings: budget & cost limits card
  budgetReadout: $('#budgetReadout'),
  budgetPerPipeline: $('#budgetPerPipeline'),
  budgetTotal: $('#budgetTotal'),
  budgetResetPeriod: $('#budgetResetPeriod'),
  budgetHumanRate: $('#budgetHumanRate'),
  budgetLimitResume: $('#budgetLimitResume'),
  budgetSave: $('#budgetSave'),
  budgetReset: $('#budgetReset'),
  // Team policy surfaces (team-policy design §11)
  teamCapsReadout: $('#teamCapsReadout'),
  policyLine: $('#policyLine'),
  mcpRunsField: $('#mcpRunsField'),
  mcpRunsLabel: $('#mcpRunsLabel'),
  mcpRunsPop: $('#mcpRunsPop'),
  tpBody: $('#tp-body'),
  tpScope: $('#tp-scope'),
  tpSync: $('#tp-sync'),

  // Agents management view
  agentsList: $('#agents-list'),
  agentsMsg: $('#agents-msg'),
  scriptsHost: $('#scripts-host'),
  scriptsMsg: $('#scripts-msg'),

  // Projects management view
  projectsList: $('#projects-list'),
  // Sync all rides the list card's head (design 2026-10-01): one node every render re-homes, so a
  // Sync all in flight keeps its busy state through a projects-changed repaint.
  projectsSyncAll: Object.assign(document.createElement('button'), { type: 'button', id: 'projects-sync-all', className: 'btn btn-quiet btn-sm', hidden: true, textContent: 'Sync all' }),
  projectsMsg: $('#projects-msg'),
  projectAddBtn: $('#project-add-btn'),
  projShell: $('#proj-shell'),
  projDetail: $('#proj-detail'),

  // Reusable confirm modal
  confirmModal: $('#confirm-modal'),
  confirmTitle: $('#confirm-title'),
  confirmMessage: $('#confirm-message'),
  confirmOk: $('#confirm-ok'),
  confirmCancel: $('#confirm-cancel'),
  confirmFields: $('#confirm-fields'),
  confirmCheckboxWrap: $('#confirm-checkbox-wrap'),
  confirmCheckbox: $('#confirm-checkbox'),
  confirmCheckboxLabel: $('#confirm-checkbox-label'),

  // Choose-a-scan-model window (#scan-model-modal)
  scanModelModal: $('#scan-model-modal'),
  scanModelTitle: $('#scan-model-title'),
  scanModelMessage: $('#scan-model-message'),
  scanModelOk: $('#scan-model-ok'),
  scanModelCancel: $('#scan-model-cancel'),
  scanModelClear: $('#scan-model-clear'),

  // Use git / Link remote modal
  projectGitModal: $('#project-git-modal'),
  projGitTitle: $('#proj-git-title'),
  projGitLead: $('#proj-git-lead'),
  projGitUrl: $('#proj-git-url'),
  projGitUrlOpt: $('#proj-git-url-opt'),
  projGitMsg: $('#proj-git-msg'),
  projGitSave: $('#proj-git-save'),
  projGitCancel: $('#proj-git-cancel'),

  // Add-project modal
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
  projAddRoot: $('#proj-add-root'),
  projAddGitRow: $('#proj-add-git-row'),
  projAddSourceBranchField: $('#proj-add-source-branch-field'),
  projAddSourceBranch: $('#proj-add-source-branch'),
  projAddFixedBranch: $('#proj-add-fixed-branch'),
  projAddGit: $('#proj-add-git'),
  projCloneUrl: $('#proj-clone-url'),
  projCloneBranch: $('#proj-clone-branch'),
  projCloneName: $('#proj-clone-name'),
  // Add several projects (review list)
  projectBulkModal: $('#project-bulk-modal'),
  projBulkTitle: $('#proj-bulk-title'),
  projBulkClose: $('#proj-bulk-close'),
  projBulkList: $('#proj-bulk-list'),
  projBulkMsg: $('#proj-bulk-msg'),
  projBulkSave: $('#proj-bulk-save'),

  // Agent creation wizard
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

  // Plugins view
  pluginsMsg: $('#plugins-msg'),
  pluginModal: $('#plugin-modal'),
  pluginModalTitle: $('#plugin-modal-title'),
  pluginModalBody: $('#plugin-modal-body'),
  pluginModalActions: $('#plugin-modal-actions'),
  pluginModalClose: $('#plugin-modal-close'),

  // Chat notifications (Settings card)
  chatSettingsHost: $('#chat-settings-host'),
  chatSettingsSave: $('#chatSettingsSave'),
  settingsTabs: $('#settings-tabs'),

  // About (Settings card): read-only app identity, painted from /api/settings
  aboutVersion: $('#aboutVersion'),
  aboutUpdateCheck: $('#aboutUpdateCheck'), aboutCheckNow: $('#aboutCheckNow'), sideUpdate: $('#side-update'),
  aboutRepoLink: $('#aboutRepoLink'),

  // Guardrails view
  guardrailsList: $('#guardrails-list'),
  guardrailsMsg: $('#guardrails-msg'),
  guardrailCreateBtn: $('#guardrail-create-btn'),

  // Memory view (Settings tab; the Projects expanders mount their own hosts)
  memoryHost: $('#memory-host'),
  memoryMsg: $('#memory-msg'),

  // Labs (Settings tab; docs/feature-flags.md)
  flagsHost: $('#flags-host'),
  flagsMsg: $('#flags-msg'),
  flagsReset: $('#flags-reset'),

  // Models view: the Catalogue tab's list and line, the Jobs tab's line, the Providers tab's card and line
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

  // Statistics view
  statsBody: $('#stats-body'),
  statsRange: $('#stats-range'),

  // Report this run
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
    bindMarkdownReady: (...a) => bindMarkdownReady(...a), pageMarkdown: (...a) => pageMarkdown(...a), buildHdMemory: (...a) => buildHdMemory(...a),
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
    state,
    hdStoreKey: (...a) => hdStoreKey(...a), bindMarkdown: (...a) => bindMarkdown(...a), bindMarkdownReady: (...a) => bindMarkdownReady(...a),
    openRunArtifactPopup: (...a) => openRunArtifactPopup(...a),
  },
});
const { rdMemoryRows, buildHdMemory, buildRdMemory, runTaskCard, paintTaskTab, buildHdTask } = taskTab;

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
    memoryApi: (...a) => memoryApi(...a), createMemoryController: (...a) => createMemoryController(...a),
    createTeamMemoryController: (...a) => createTeamMemoryController(...a), confirmModal: (...a) => confirmModal(...a),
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
    promptModal: (...a) => promptModal(...a), paintAwayMenuRow: (...a) => paintAwayMenuRow(...a), paintTheme: (...a) => paintTheme(...a),
    paintScreensaver: (...a) => paintScreensaver(...a), syncRunEngine: (...a) => syncRunEngine(...a),
    refreshVersionStatus: (...a) => refreshVersionStatus(...a), paintKeepAwakeRow: (...a) => paintKeepAwakeRow(...a),
    paintExtensionInstall: (...a) => paintExtensionInstall(...a), paintExtensionPairings: (...a) => paintExtensionPairings(...a),
    paintTeamCapsReadout: (...a) => paintTeamCapsReadout(...a), loadProjects: (...a) => loadProjects(...a), openSetup: (...a) => openSetup(...a),
    scanModelsFrom: (...a) => scanModelsFrom(...a), paintScanModelPickers: (...a) => paintScanModelPickers(...a),
    readScanModelPickers: (...a) => readScanModelPickers(...a), paintScanEffort: (...a) => paintScanEffort(...a),
    wireScanEngineChange: (...a) => wireScanEngineChange(...a), openFolderBrowser: (...a) => openFolderBrowser(...a),
    pickFolder: (...a) => pickFolder(...a), loadPresetsView: (...a) => loadPresetsView(...a), loadMemoryTab: (...a) => loadMemoryTab(...a),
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
const { paintTheme, paintScreensaver } = lookSettings;

const modelsPage = createModelsView({
  host: el,
  deps: {
    showView, JOBS_PART_OF, currentView, state, parseHash, views,
    returnAfterAdd: (...a) => returnAfterAdd(...a), openSetup: (...a) => openSetup(...a), testModelRow: (...a) => testModelRow(...a),
    confirmModal: (...a) => confirmModal(...a), refreshFreeDaily: (...a) => refreshFreeDaily(...a),
    testFlow: (...a) => testFlow(...a), readyEngines: (...a) => readyEngines(...a), selectedProjectPath: (...a) => selectedProjectPath(...a),
    loadConfig: (...a) => loadConfig(...a), loadRunDefaults: (...a) => loadRunDefaults(...a), pageEscapeYields: (...a) => pageEscapeYields(...a),
    hideInfoTip: (...a) => hideInfoTip(...a), loadSettings: (...a) => loadSettings(...a),
    get engineReadyRows() { return engineReadyRows; },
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

const memoryControllers = createMemoryControllers({
  host: el,
  deps: {
    state, MEMORY_DEFRAG_WORKFLOW_ID,
    histDetailParam: (...a) => histDetailParam(...a), confirmModal: (...a) => confirmModal(...a),
    openNewScheduleDialog: (...a) => openNewScheduleDialog(...a), pluginModal: (...a) => pluginModal(...a),
    pluginModalShows: (...a) => pluginModalShows(...a), closePluginModal: (...a) => closePluginModal(...a),
    selectedProjectPath: (...a) => selectedProjectPath(...a), ensureHistoryLoaded: (...a) => ensureHistoryLoaded(...a),
    get historyAll() { return historyCache.historyAll; },
  },
});
const {
  memoryApi, memoryRunInfo, memoryHosts, createMemoryController, createTeamMemoryController, loadMemoryTab, pokeGlobalMemory,
} = memoryControllers;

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
  ensureWorkspaceOptions, buildRunBody, openScheduleExample, openNewScheduleDialog, closeStartMenu, beginRun, setFormMsg, openNewPipeline,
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
    buildRdWorkflow, buildRdQa, buildRdTask, buildRdOverview, rdMemoryRows, buildRdMemory, buildRdActions, buildRdDiff, buildRdChanges,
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

// The shared dialog anatomy (dialog-layout.mjs): keep the head/foot edge dividers of every static .dlg current.
watchDialogEdges(document);

// ---------------------------------------------------------------------------
// WebSocket
// ---------------------------------------------------------------------------
// Runs redesign §5a.2: one connection state feeds the one banner (#conn-banner). The socket's close reports lost(),
// the next hello back(); the banner shows only after 3 s, so a routine reconnect never flashes it.
function retryConnection() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (!state.wsReady) connectWS();
}
const conn = createConnection({
  onChange: (down) => {
    paintConnectionBanner(document.getElementById('conn-banner'), down, { onRetry: retryConnection });
    // D6: back online — the hello already re-sent the live runs; catch up History and the groups once. On the Runs
    // view onHello reloads both itself, so only the other views reload here.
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
    // Why: Without a new set per socket, a live run's log keeps the gap of the time this tab was offline.
    state.helloSubscribed = new Set();
    // Automatic workspace re-scans the page is following: replay what this socket missed.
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
    // 4001: the server closed it because the sign-in token it opened with expired (W7). Reconnect
    // straight away: the gate in front checks the session again on the new upgrade.
    if (e?.code === 4001) { scheduleReconnect(50); return; }
    sessionGuard.check(); // behind an identity proxy, a dropped socket may be an expired sign-in
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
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

// ---------------------------------------------------------------------------
// Alerts (alerts.mjs): desktop notifications for a run waiting on a person and the
// waiting badge. Per browser, off until turned on in Settings › General › Alerts.
// Storage is read lazily so a missing or throwing localStorage never stops boot.
// ---------------------------------------------------------------------------
const alerts = createAlerts({
  Notification: typeof window.Notification === 'function' ? window.Notification : null,
  doc: document,
  nav: navigator,
  storage: { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) },
  win: window,
  onOpen: (target) => {
    if (target.askThread) { openChat({ threadId: target.askThread }); return; }   // chats live on the Chat page: open that chat
    if (target.href) { location.hash = target.href; return; }   // §5a.5: what the run's list row opens
    location.hash = target.schedule ? 'schedules' : rdHash(target.runId);
  },
});
/** The run as alerts.mjs names it (makeRun's '(untitled)' placeholder is no title: the id stands in), with its list
 *  row's status line and target (§5a.5): the group row's for a group member. This only runs from the hello and frame
 *  handlers, after the module has evaluated. */
const alertRun = (r) => {
  const home = r.pipelineId ? groupHomeOf(r.pipelineId) : null;
  return {
    runId: r.runId, title: r.title === '(untitled)' ? '' : r.title,
    line: home ? home.row.model.line : rdModel(r).line,
    href: home ? home.row.href : `#${rdHash(r.runId)}`,
  };
};

// ---------------------------------------------------------------------------
// Sidebar collapse (icon rail) + the responsive nav tiers. `sidebarCollapsed` is
// the user's PREFERENCE and applies above 1080px only. Tablets (761-1080px) always
// get the rail; phones (<=760px) get the FULL column as a drawer behind #mbar-menu.
// railCollapsed() is the one reader every paint uses; nothing here persists a tier.
// Persistence is private-mode-safe (every storage access is try/catch'd).
// ---------------------------------------------------------------------------
const SIDEBAR_KEY = 'worca-cc.sidebar.collapsed';

function readSidebarCollapsed() {
  try { return localStorage.getItem(SIDEBAR_KEY) === '1'; }
  catch { return false; }                    // private mode / storage disabled
}

let sidebarCollapsed = readSidebarCollapsed();

// Why: Same widths as responsive-nav.css: where they differ, the phone menu button opens nothing.
const PHONE_NAV_QUERY = '(max-width:760px)';
const RAIL_TIER_QUERY = '(max-width:1080px)';
function navMedia(q) {
  try { return typeof window.matchMedia === 'function' ? window.matchMedia(q) : null; }
  catch { return null; }
}
const phoneNavMq = navMedia(PHONE_NAV_QUERY);
const railTierMq = navMedia(RAIL_TIER_QUERY);
const isPhoneNav = () => !!(phoneNavMq && phoneNavMq.matches);
/** The rail state every paint reads: phones never (the drawer is the full column),
 *  tablets always, desktop by preference. */
function railCollapsed() {
  if (isPhoneNav()) return false;
  if (railTierMq && railTierMq.matches) return true;
  // Ask worca beside the page (L11): a pushing side column folds the menu while the page would be under 640px. Never stored.
  if (chatPage.askSide && chatPage.askSide.forcesRail()) return true;
  return sidebarCollapsed;
}

// ── Band hairlines ──────────────────────────────────────────────────────────
// The logo row and the foot stay put while #side-scroll scrolls between them: a hairline
// shows at an edge only while pages run under it (style.css .under-top / .under-bottom).
// Repainted on scroll, resize, every rail change (repaintNavMode) and level change, and —
// through a ResizeObserver on the band and the nav — whenever rows or the foot change height.
// Looked up per call (no module-level const): repaintNavMode may run before this line does.
function paintSideEdges() {
  const aside = $('.sidebar');
  const band = document.getElementById('side-scroll');
  if (!aside || !band) return;
  aside.classList.toggle('under-top', band.scrollTop > 0);
  aside.classList.toggle('under-bottom', band.scrollTop + band.clientHeight < band.scrollHeight - 1);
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
  }
}

function applySidebarCollapsed() {
  const collapsed = railCollapsed();
  const aside = $('.sidebar');
  if (aside) aside.classList.toggle('collapsed', collapsed);
  document.body.classList.toggle('rail-collapsed', collapsed);
  // Ask worca beside the page: while the side column folds the menu, its toggle can neither unfold it nor store a choice.
  document.body.classList.toggle('ask-side-rail', !isPhoneNav() && !(railTierMq && railTierMq.matches) && !!(chatPage.askSide && chatPage.askSide.forcesRail()));
  const btn = $('#side-toggle');
  if (btn) {
    btn.setAttribute('aria-expanded', String(!collapsed));
    const label = collapsed ? 'Expand menu' : 'Collapse menu';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
  // The rail has no visible labels, so mirror each button's label into a native
  // tooltip while collapsed (the mock does this on all twelve). Written by JS,
  // never as markup: keep the CTA and Settings open-tags free of a static title=
  // (the ui-nav-sections regexes that pinned them verbatim are no longer tested).
  // `data-rail-title` marks the ones WE wrote, so expanding removes only those.
  // Runs is excluded — updateNavCounts owns its title (the needs-you/live
  // counts). It has not run yet at the boot call below; showView does.
  // `:scope >` mirrors the CSS rule exactly: only the label span is a direct child.
  // The dataset.nav fallback can only fire if a button ever loses its label
  // span; an empty title would otherwise leave the button both tooltip-less and
  // silently "handled".
  // The rail's own squares only (children of .nav).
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
}

/** Everything that renders differently on the rail: one call after the rail state moves
 *  (the toggle, or a viewport crossing a tier). */
function repaintNavMode() {
  applySidebarCollapsed();
  updateNavCounts();             // Runs' title/aria-label (both states)
  renderPipelineTabs();          // child rows <-> initials tiles
  paintSideEdges();              // the band heights moved
}

function setSidebarCollapsed(v) {
  sidebarCollapsed = !!v;
  // A write that throws (private mode) must not stop the in-memory flip.
  try { localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? '1' : '0'); }
  catch { /* private mode */ }
  repaintNavMode();
}

$('#side-toggle')?.addEventListener('click', () => { if (!document.body.classList.contains('ask-side-rail')) setSidebarCollapsed(!sidebarCollapsed); });

// The rail's Running actions: one tile (a green dot and the count) opening the same rows, Stop
// included, in a side flyout — so a running service stays stoppable on the rail too.
const sideActionsTile = $('#side-actions-tile');
const sideActionsFly = $('#side-actions-fly');
const sideActionsFlyout = sideActionsTile && sideActionsFly
  ? createFlyout({ doc: document, win: window, trigger: sideActionsTile, menu: sideActionsFly, mode: 'side' })
  : null;

// ── Top bar search (topnav-search.mjs over global-search.mjs) ─────────────────────────────────
// Created here, before any page-level Escape handler: its capture listener consumes the Escape that
// closes it, so a run's detail never steps back on the same key. Runs, projects and workspaces are
// read from memory on every render; workflows and schedules are fetched when the popover opens —
// never per keystroke — and kept for the next open.
const topnavLazy = { workflows: [], schedules: [], tickets: [], plugins: [], catalog: [], connectors: [] };
// The plugin lists (GET /api/plugins, GET /api/marketplaces — local reads, never the marketplace sync) are read at most
// once per popover open and only while stale: plugins-changed marks them, the Marketplace page's own reads refill them.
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
    // D17: the label words in use on listed runs (the items carry [] while runLabels is off).
    labels: [...new Set([...live, ...history].flatMap((r) => r.labels || []))].sort(),
    level: currentLevel(), flags: currentFlags(),
    // Add-ons model rows: your own, plugin and team-policy catalogue entries (state.models, from /api/config at boot).
    models: (state.models || []).filter((m) => m && (m.custom === 'global' || m.custom === 'plugin' || m.custom === 'policy'))
      .map((m) => ({ id: m.id, label: m.label || m.id, source: m.custom, plugin: m.plugin || '' })),
    ...topnavLazy,
  };
}
// A route by hash text. The same hash fires no hashchange, so route it directly (as the Settings tab buttons do).
function gotoHash(hash) {
  const target = String(hash).replace(/^#/, '');
  if (location.hash.slice(1) !== target) { location.hash = target; return; }
  const i = target.indexOf('/');
  showView(i < 0 ? target : target.slice(0, i), i < 0 ? '' : target.slice(i + 1));
}
// A locked search result: open the place that unlocks it, then take the user on (search-unlock.mjs).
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
  // The Ask Worca row: Chat opens with what was typed in the composer, unsent (worca Chat R3).
  onAsk: (query) => { openChat({ text: query }); },
  // Ask worca beside the page (L7): on a page with the side column the row says where the text goes.
  askRow: () => (chatPage.askSide && chatPage.askSide.available() ? { title: 'Ask worca', meta: 'with this page' } : { title: 'Ask in Chat', meta: 'opens a chat' }),
  navigate: (href) => { location.hash = href; },
  openWorkflow: (id) => { void openWorkflowFromAsk(id); },
  openSetting: (row) => { if (row.locks && row.locks.length) searchUnlock.arm(row); else gotoHash(row.href); },
  // D17: "Runs tagged hotfix" adds the word to the Runs list label filter and opens the Runs LIST: a bare #runs
  // reopens the remembered run (D6), which may sit outside the filter, so go through goRunsList.
  onLabel: (label) => {
    if (!runsUi.view.labels.includes(label)) setRunsView({ labels: [...runsUi.view.labels, label] });
    goRunsList();
  },
  // #948 s2: the Chats group (title and message text, server-side), first on the Chat page.
  searchChats: (q) => fetch(`/api/ask/threads?limit=${CHAT_LIMIT}&q=${encodeURIComponent(q)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((b) => chatRows(b && Array.isArray(b.threads) ? b.threads : [])),
  chatsFirst: () => document.body.classList.contains('view-chat'),
});

// Restore before the first paint. `.sidebar` transitions width/flex-basis over
// .2s so the toggle animates; a restore is a starting state,
// not a gesture. This script is deferred, so the class lands after the first
// style pass and the transition fires: measured in headless Chrome, the column
// slid into the rail on every reload (transitionstart at ~50ms, still one pixel
// short of full width). Suppress it for this one call, force the layout so the collapsed width
// becomes the transition's start value, then hand the transition back.
const railAtBoot = railCollapsed() ? $('.sidebar') : null;
if (railAtBoot) railAtBoot.style.transition = 'none';
applySidebarCollapsed();
if (railAtBoot) {
  void railAtBoot.offsetWidth;   // flush the un-transitioned layout
  railAtBoot.style.transition = '';
}

// ── Phone drawer (<=760px) ──────────────────────────────────────────────────
// #mbar-menu slides the SAME aside in (style.css "Responsive nav tiers"). While it
// is open the page behind is inert (inert, not aria-hidden: only inert removes
// focusability — see the track screens), focus starts on #side-close and comes back
// to the hamburger. Any route closes it: a drawer button here, and showView for
// back/forward and deep links. Only a route closes it: a popup trigger (the account corner) and a
// button inside a popup that is not a page keep it open.
let mobileNavOpen = false;
const mbarMenu = $('#mbar-menu');
const navScrim = $('#nav-scrim');
function setMobileNavOpen(open) {
  const next = !!open && isPhoneNav();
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
  if (next) $('#side-close')?.focus();
  else if (hadFocus) mbarMenu?.focus();
}
mbarMenu?.addEventListener('click', () => setMobileNavOpen(!mobileNavOpen));
navScrim?.addEventListener('click', () => setMobileNavOpen(false));
$('#side-close')?.addEventListener('click', () => setMobileNavOpen(false));
$('.sidebar')?.addEventListener('click', (e) => {
  if (!mobileNavOpen) return;
  const b = e.target.closest && e.target.closest('button');
  // A popup trigger, or a button inside a popup that is not a page (a mode, the away row), is no
  // route; a page inside a popup ([data-nav]: Settings, Details, Raise limit, Free requests) is.
  if (!b || b.matches('[aria-haspopup]') || (b.closest('[role="menu"]') && !b.matches('[data-nav]'))) return;
  setMobileNavOpen(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !mobileNavOpen || e.defaultPrevented) return;
  // A dialog over the drawer (the interface-mode cards, a confirm) or a running tour owns Esc.
  if (document.querySelector('.viewer-modal:not(.hidden), .guide-layer')) return;
  setMobileNavOpen(false);
});
/** A viewport crossing 760px or 1080px: drop an open drawer, then re-lay the column out. */
function onNavTierChange() {
  if (!isPhoneNav()) setMobileNavOpen(false);
  repaintNavMode();
}
for (const m of [phoneNavMq, railTierMq]) {
  if (!m) continue;
  if (typeof m.addEventListener === 'function') m.addEventListener('change', onNavTierChange);
  else if (typeof m.addListener === 'function') m.addListener(onNavTierChange);   // Safari < 14
}
/** The top bar names the open page (topnav.mjs#pageTitle). `name` is the route itself, so
 *  #running/<id> and #history/<key>/<id> read "Runs" like the list. Painted on every showView. */
function paintTopnavTitle(name) {
  const t = document.getElementById('topnav-title');
  if (t) t.textContent = pageTitle(name);
}

// ---------------------------------------------------------------------------
// Spend. One /api/budget snapshot drives the ring around the account avatar, the
// account menu's spend card and the New-view creation gate. Refreshed at boot, on
// every `hello`, on `budget-changed`/`pipelines-changed`, and on a slow tick.
// ---------------------------------------------------------------------------
const budgetState = { budget: null, timer: null, fetching: false, pending: false, lastFetchMs: 0 };

// How long an idle tab may keep painting the snapshot it last fetched. The tick
// below runs every `interval` and deliberately does NOT fetch while idle; this
// is the slow cadence layered on top of it, so a limit raised or cleared
// elsewhere (a broadcast this tab never saw) cannot outlive the tab.
const BUDGET_IDLE_REFETCH_MS = 5 * 60000;    // 5 min = every 5th tick at the 60s default

// A refresh asked for mid-flight used to be DROPPED: two broadcasts close
// together (a total limit set, then cleared; `pipelines-changed` + a run's
// `done`) collapsed into ONE fetch and the OLDER snapshot stayed latched in
// budgetState.budget until a reload. Record the request instead and run one
// trailing fetch per in-flight window — any number of requests made during a
// fetch collapse into that single trailing fetch.
// ── OpenRouter free-model requests (openrouter-free-view.mjs) ────────────────
// Refreshed with the budget (every spend-moving event and its tick), at most every 20s:
// the server keeps its own reading of OpenRouter and lowers it per :free call.
const freeDailyState = { status: null, lastFetchMs: 0, fetching: false };

async function refreshFreeDaily({ force = false } = {}) {
  if (freeDailyState.fetching || (!force && Date.now() - freeDailyState.lastFetchMs < 20_000)) return;
  freeDailyState.fetching = true;
  freeDailyState.lastFetchMs = Date.now();
  try {
    const res = await fetch(`/api/openrouter/free-daily${force ? '?refresh=1' : ''}`);
    if (res.ok) freeDailyState.status = await safeJson(res);
  } catch { /* transient: keep the last one */ } finally { freeDailyState.fetching = false; }
  paintFreeDaily();
}

/** The free-request row closes the account menu's spend card (paintSpendCard). */
function paintFreeDaily() {
  paintSpendCard();
  applyFreeDailyToNewView();
  // On any Models tab: the row is in the Providers panel, drawn or not (paintProviderFreeDaily no-ops without it), so
  // an answer that lands while another tab shows is still on the row when Providers opens.
  if (currentView() === 'models') paintProviderFreeDaily();
}

/** Models › Providers: the allowance under the OpenRouter row, without pressing Test. */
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
      budgetState.lastFetchMs = Date.now();   // also feeds the idle re-verify cadence
      // Per-attempt, so a transient failure still lets a pending request through.
      try {
        const res = await fetch('/api/budget');
        const data = await safeJson(res);
        if (res.ok) { budgetState.budget = data; paintBudget(); }
      } catch { /* transient */ }
    } while (budgetState.pending);
  } finally { budgetState.fetching = false; budgetState.pending = false; }
}

function paintBudget() {
  const b = budgetState.budget;
  if (!b) return;
  // A block is never hidden at any interface mode: the corner's name says so, the card says until when.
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
    // The usage rings: a window whose reset has passed is refetched (the server drops it), never polled otherwise.
    if (usageResetPassed()) void refreshUsage();
    const b = budgetState.budget;
    if (!b) return;
    // Refetch when spend can actually move (live runs) or the window has rolled
    // over (spend resets to $0 and blocked must clear server-side — repainting
    // the pre-reset snapshot would keep the UI "blocked" forever while idle).
    if (liveRuns().length || Date.now() >= b.windowEndMs) { refreshBudget(); return; }
    // Idle re-verify, minutes apart — NOT every tick. Limits change outside this
    // tab too, and a broadcast can be missed (socket drop, another window), so
    // the snapshot gets re-derived server-side on a slow cadence rather than
    // being painted from cache until a reload. Any other refresh (a broadcast, a
    // run ending) pushes lastFetchMs forward, so this only fires while genuinely idle.
    if (Date.now() - budgetState.lastFetchMs >= idleRefetchMs) { refreshBudget(); return; }
    // Idle countdown: windowEndMs is the fixed anchor; the fetched msUntilReset
    // is stale by definition. Recompute the remainder, then repaint — no fetch.
    b.msUntilReset = Math.max(0, b.windowEndMs - Date.now());
    paintBudget();
  }, interval);
  budgetState.timer.unref?.();                 // no-op in browsers/jsdom (number)
}

// Who started a run (the server's identity.mjs): the name to show, or '' when there is
// nobody in particular — null, or 'local' on a local install / the CLI.
function attributedName(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s !== 'local' ? s : '';
}

// Who is looking (GET /api/whoami, fetched once at boot). People are shown ONLY on a shared
// deployment — a real per-person sign-in (Cloudflare Access or a trusted header). A local
// install, or a one-person WORCA_IDENTITY_NAME deployment, stores who started a run but
// shows none of it: there is only ever one answer to "who".
const viewer = { shared: false, name: null };

/** The person to show for a stored name, or '' (not shared, nobody, or 'local'). */
function personShown(v) {
  return viewer.shared ? attributedName(v) : '';
}
/** True when `name` is the signed-in viewer (case-insensitive). */
function isViewer(name) {
  return !!(viewer.name && name && name.toLowerCase() === viewer.name.toLowerCase());
}
/** The short label for cards and banners: 'you' for the viewer, else the name, else ''. */
function personLabel(v) {
  const n = personShown(v);
  return !n ? '' : isViewer(n) ? 'you' : n;
}
/** A neutral initials circle; `title` is the full sentence. Text only, never markup. */
function personIni(name, title) {
  const el = document.createElement('span');
  el.className = 'person-ini';
  el.textContent = personInitials(name);
  el.setAttribute('aria-hidden', 'true');
  if (title) el.title = title;
  return el;
}
/** The detail-header person chip: initials circle + the full name (never "you"). */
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

// The account corner and its identity card, and the viewer every people-label compares against.
// Fetched once at boot; a failed call leaves "Profile" (nobody in particular).
async function loadWhoami() {
  try {
    const res = await fetch('/api/whoami');
    if (!res.ok) return;
    const who = await res.json();
    const name = attributedName(who && who.name);
    viewer.shared = !!(who && who.shared === true && name);
    viewer.name = viewer.shared ? name : null;
    acctState.account = describeAccount(who);
    paintAccount();
    paintIdentityCard(document.getElementById('acct-id'), acctState.account);
    if (viewer.shared) repaintPeople();
  } catch { /* nobody is shown */ }
}

// Everything that shows a person, repainted once the viewer is known (boot races the
// hello snapshot and the History fetch). Each painter is idempotent.
function repaintPeople() {
  try { if (livePage.runDetailState.screen && runs.get(livePage.runDetailState.runId)) repaintRunDetail(runs.get(livePage.runDetailState.runId)); } catch { /* none open */ }
  try { if (Array.isArray(historyCache.historyAll) && historyCache.historyAll.length) paintHistory(); } catch { /* not loaded */ }
  try { if (inRunsView()) paintRunsList(); } catch { /* not booted */ }   // no History loaded yet
  try { schedulesView.repaint(); } catch { /* not booted */ }
}

// ── The account corner and its menu (account-menu.mjs) ─────────────────────────
// The corner sits at the foot of the sidebar: the avatar (who is looking), the usage rings (usage-view.mjs),
// a violet dot while away. Its menu opens upward: "Signed in as" (a shared identity only), the spend
// card with Usage under it (a side menu), the Away and Keep awake switches, then the preferences: the team setup notice,
// the appearance icons, Interface mode (a side menu) and Settings last. A switch or a theme change leaves it
// open; a route closes it.
const acctState = { account: describeAccount(null), away: null };   // away: describeAwayRow's last answer
const acctBtn = document.getElementById('side-acct');
const acctMenu = document.getElementById('acct-menu');
// focusChecked: false — a keyboard open lands on the first item, not on the
// checked theme icon.
// The team setup notice repaints each time the menu opens (paintTeamNotice is a hoisted function declaration below).
const acctFly = createFlyout({ trigger: acctBtn, menu: acctMenu, mode: 'up', focusChecked: false, onOpen: () => { void paintTeamNotice(); } });
paintAppearanceIcon(document.querySelector('#acct-menu .theme-sect > .mi-ic'));
// Interface mode's side menu hangs off the menu (side-flyout closes it with the menu, and Escape
// closes it first); ui-level.mjs fills it, and a pick there is a choose like a dialog card.
createFlyout({ trigger: document.getElementById('acct-lvl'), menu: document.getElementById('lvl-menu'), mode: 'beside', parent: acctMenu });
// Usage (usage-view.mjs): the providers' plan-limit readings (GET /api/usage-limits) as the avatar's rings, the
// menu's row under the spend card and its submenu, which hangs off the menu exactly as Interface mode's does. Refetched on its push
// (usage-limits-changed), on hello and on pipelines-changed (a usage-limit pause, resume or stop), and on the budget
// tick only when a window's reset has passed. One fetch in flight plus one trailing; a failure keeps the last answer.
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
      } catch { /* transient: keep the last answer */ }
      paintUsage();
    } while (usageState.pending);
  } finally { usageState.fetching = false; usageState.pending = false; }
}
/** The avatar's rings and name, the Usage row and an open submenu. A row that hides takes its open submenu with
 *  it, and focus goes to the menu's first item. */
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
paintAccount();                // the first paint: "Profile" until /api/whoami answers

/** The spend card: the budget snapshot and the free-request row; shown at every interface mode. */
function paintSpendCard() {
  const mount = document.getElementById('acct-spend');
  if (!mount) return;
  const card = renderSpendCard(budgetState.budget, { fmt: { usd: fmtUsd, usd4: fmtUsd4 }, free: freeDailyState.status });
  // Re-rendered under the keyboard (a budget tick, pipelines-changed, a free-request refresh): focus
  // stays on the same button of the new card, or goes back to the corner when that button is gone.
  const focused = mount.contains(document.activeElement) ? (document.activeElement.closest('.mc-free') ? '.mc-free' : '.mc-btn') : null;
  mount.replaceChildren(...(card ? [card] : []));
  mount.hidden = !card;
  if (focused) (mount.querySelector(focused) || acctBtn).focus();
  if (acctFly.isOpen()) acctFly.reposition();
}
// The card's buttons are re-rendered on every paint, so route the menu from the container. Settings
// is a navLinks row (it lights while Settings is open); the rest name their view in data-nav (which
// also closes the menu) and, when they open one card of it, the full hash in data-hash.
acctMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-nav]');
  if (!b || b.id === 'acct-settings') return;
  const target = b.dataset.hash || b.dataset.nav;
  if (location.hash.slice(1) === target) showView(...splitRoute(target));
  else location.hash = target;
});

// ---------------------------------------------------------------------------
// Server message router. Multi-run: every run's events arrive here (the server
// broadcasts every run to every socket). Each event carries its own runId; we
// fan it out to the matching per-run model.
// ---------------------------------------------------------------------------
// Frames after which the app re-reads lists without a `*-changed` name: a (re)connect, a flag change, git found or lost.
const DEDUP_RESET_FRAMES = new Set(['hello', 'flags', 'git']);
/** What one frame does, by its type. Its own type wins over the family its prefix names (FRAME_FAMILIES). */
const FRAMES = {
  hello(msg) {
    const asked = historyCache.historyLoadToken;
    conn.back();   // after a visible outage, off the Runs page, this reads History itself
    onHello(msg, { historyAsked: historyCache.historyLoadToken !== asked });
    refreshRunningActions();
    void refreshUsage();
    if (terminalTool) terminalTool.onHello(msg);
    if (toolPanel) toolPanel.onContextChange();   // a boot on a live run page: the run (and its pipeline id) arrives with this hello
    if (Array.isArray(msg.extensionPairs)) msg.extensionPairs.forEach((r) => void promptExtensionPair(r));
  },
  flags(msg) {                 // D6: a flag changed (Settings in any tab, or the API)
    applyFlags(msg.flags);
    if (flagsTabCtl && currentView() === 'settings' && router.currentSettingsTab === 'experimental') void flagsTabCtl.load();
  },
  git(msg) { applyGit(msg.git); },
  'setup-apply'(msg) { guides.setupDialog?.onFrame(msg); },
  // open_tab (issue 1064 slice 3): the assistant opened a tab in a chat; the panel takes it in when that chat is on screen.
  'ask-tool-tabs'(msg) {
    const v = toolPanel?.view();
    const onScreen = v?.side?.type === 'chat' && v.side.id === msg.threadId;
    const inColumn = !onScreen && !!chatPage.askSide?.shown?.() && chatPage.askPanel?.threadId?.() === msg.threadId;
    // Brought forward (open_tab on an open tab): every page holding that tab takes the new line, so its next mirror PUT
    // keeps it (review minor 5); only a page showing the chat brings the tab forward.
    if (typeof msg.focus === 'string') { void toolPanel?.focusTab(msg.focus, stateOfTarget(msg.target), { show: onScreen || inColumn }); return; }
    if (!onScreen && !inColumn) return;
    if (onScreen) void toolPanel?.pullMirror();
    else void toolPanel?.pullChat(msg.threadId);   // the panel may not be built yet (null until boot)
  },

  'channel-status'(msg) { onChannelStatus(msg); },

  // Agent-generation events are tagged by genId (not runId) and ride the same
  // broadcast socket.
  'agentgen-progress'(msg) { onAgentGenEvent(msg); },

  'design-attached'(msg) { chatPage.askPanel?.setDesign(msg.threadId, msg.designId); },   // start_design: the design opens beside its chat

  // History PR-enrichment batches are token-tagged (not runId-tagged) and ride the
  // same broadcast socket.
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
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);   // chat widgets fixes C2: the run's card beside a chat reads it again
  },

  'pr-watch-changed'(msg) {
    // Exact identity: the run's store key, its id and (a workspace's) member.
    refreshRdPrStatus(msg.projectKey, msg.pipelineId, msg.memberKey || '');
    refreshChatPrWatch(msg);                       // the chat's pull-request cards show the same watch, read-only
    // D31: a live Watch PR fix run reads Fixing on the list's PR chip; a frame without `fixing` clears it.
    const row = !msg.memberKey ? (historyCache.historyAll || []).find((p) => p && p.id === msg.pipelineId) : null;
    if (row && row.pr && typeof row.pr === 'object') { row.pr.fixing = !!msg.fixing; historyRowsEdited(); updateNavCounts(); scheduleRunsPaint(); }
    chatPage.chatRunCards?.refreshPipeline(msg.pipelineId);  // Shaper s5 (D23): the run's card re-reads its watch fact
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);   // chat widgets fixes C2: the run's card beside a chat reads it again
  },
  // Shaper s5 (D16): a round of a run (Ask for changes, a Watch PR fix run) changed: its origin's card re-reads its
  // rounds. `threadIds` is for the Runs redesign's unread mark.
  'round-changed'(msg) { chatPage.chatRunCards?.refreshPipeline(msg.origin); },
  'run-groups-changed'(msg) {
    gatherRunGroups();
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);   // chat flow C10: a chat that follows a run sequence reads its follows again
  },

  // Sidebar-count mutations (pipeline delete, project/workspace create+delete) are
  // broadcast globally with NO runId. Re-read the authoritative counts; if the affected
  // view is open, also reload it so its rows reflect the change.
  'pipelines-changed'(msg) {
    // The server finished a run (its base check is now allowed): the History repaint below asks for it.
    if (msg.settledRunId && runs.has(msg.settledRunId)) runs.get(msg.settledRunId).settled = true;
    scheduleOnboardingRefresh();
    refreshAllCounts();
    refreshBudget();
    void refreshUsage();
    // An archive / delete names the parked live runs the server evicted, and the pipelines: every tab drops its copies
    // of them, also one from before a server restart that the server holds no entry for.
    const goneRuns = new Set(Array.isArray(msg.removedRunIds) ? msg.removedRunIds : []);
    const gonePipelines = new Set(Array.isArray(msg.removedPipelineIds) ? msg.removedPipelineIds : []);
    // Read before the drop: a dropped copy uncovers the History row it hid.
    const outdated = historyMayBeOutdated(gonePipelines);
    if (goneRuns.size || gonePipelines.size) dropParkedRuns((e) => goneRuns.has(e.runId) || gonePipelines.has(e.pipelineId));
    // A resume that lost the claim never ran: the server withdrew its entry, so the card (still `starting`) goes too.
    if (Array.isArray(msg.withdrawnRunIds) && msg.withdrawnRunIds.length) {
      const lost = new Set(msg.withdrawnRunIds);
      dropParkedRuns((e) => lost.has(e.runId), { anyStatus: true });
    }
    // The Archived feed, once loaded, goes stale on the same change: reloadRunsHistory refetches it while the Runs
    // page is open; elsewhere it is dropped so the next Archived paint fetches afresh, and History is reloaded only when
    // its rows can be outdated (#1659). A list not reloaded may not decide a remembered run is gone until it is (#1566).
    historyChanged({ outdated });
    gatherRunGroups();
    if (currentView() === 'stats') loadStatsView();
    // The Schedules page's Done follows a run that finishes (its outcome): one reload a second at most.
    if (currentView() === 'schedules') {
      clearTimeout(schedulesPipelinesTimer);
      schedulesPipelinesTimer = setTimeout(() => { if (currentView() === 'schedules') void schedulesView.load(); }, 1000);
    }
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);   // chat widgets fixes C2: a settled run's card reads it again (after `settled`)
  },
  // A cost pause or a budget-key settings save moves spend/limits; the indicator
  // is global, so repaint it regardless of the open view.
  'budget-changed'(msg) { refreshBudget(); },
  // A provider's plan-limit reading changed (usage-view.mjs): the avatar's rings, the Usage row and its submenu.
  'usage-limits-changed'(msg) { void refreshUsage(); },
  // Requirements: a feature changed (a round finished, an edit, another tab), or a Product brief (`brief`:
  // '<scopeType>:<scopeKey>', A7 §5). Only the open page repaints, and only when the frame concerns it.
  'requirements-changed'(msg) { if (currentView() === 'requirements') void requirementsView.changed(msg.seq, msg.brief); },
  // Workflow tests (D33): it carries testRunId, never runId, so it never makes a run.
  'workflow-tests-changed'(msg) { wfvTests.changed(msg); },
  // Scheduled runs: a ticket or a repeating schedule changed (here, in another tab, from the
  // CLI, or because the scheduler tick started/missed/skipped something).
  'schedules-changed'(msg) {
    refreshAllCounts();
    gatherRunGroups();   // a feature's tickets and members move with its schedules
    if (currentView() === 'schedules' || inRunsView() || router.currentShownView === 'group') void schedulesView.load().then(() => { if (inRunsView()) { paintRunsList(); rdRepaintOpenGlance(); } repaintLimitNotices(); paintGroupPageNow(); });
  },
  'extension-pair-request'(msg) { void promptExtensionPair(msg.request); },
  'extension-pairings-changed'(msg) { pairRequestResolved(msg.requestId); void paintExtensionPairings(); },
  notification(msg) {
    if (msg.type === 'notification') alerts.onScheduleNotification(msg.notification);
    refreshAllCounts();
    if (currentView() === 'schedules') void schedulesView.loadFeed();
  },
  // Another tab saved a Settings card: repaint ours from the server so a stale
  // checkbox/field cannot be "saved" back over the change.
  'settings-changed'(msg) {
    // Settings › Memory's defragment pair may be what changed: an open Memory tab repaints the card
    // and reloads the scope (the health hint names the model), and the Memory defragment workflow's
    // memo is dropped so its agent rows re-read the pinned pair — at once when New pipeline is
    // showing it (an entry to New pipeline drops the whole memo anyway).
    if (memoryControllers.memoryTabCtl) void memoryControllers.memoryTabCtl.load(memoryControllers.memoryTabCtl.selectedName(), { keepDraft: true });
    delete state.workflowCache[MEMORY_DEFRAG_WORKFLOW_ID];
    if (currentView() === 'new' && capabilitiesOf(state.workflowId).takesMemoryScope) void renderWorkflowConfig(state.workflowId);
    void refreshAwayBodies().catch(() => {});
    // The default engine or a slot may have changed in another tab: New pipeline re-reads them.
    if (currentView() === 'new') void loadRunDefaults(state.runTarget === 'workspace' ? '' : (state.projectDir || ''));
    // The Catalogue's Used by, Default and hidden built-ins follow what another tab saved.
    if (currentView() === 'models') void loadModelsView();
    // The Jobs tab re-reads what is saved under its draft (kept); never the readiness preflight, from any view.
    if (mvState.jobs.loaded) void loadJobs({ engines: false });
    // Both pages that show settings cards load them again when they open: any other page reads only what it shows.
    if (currentView() === 'settings' || currentView() === 'models') void loadSettings();
    else void loadSharedSettings();
  },
  'away-hours'(msg) { onAwayHoursEdge(msg); },
  'onboarding-changed'(msg) { scheduleOnboardingRefresh(); },
  'clone-changed'(msg) { onCloneJob(msg.job); },
  'projects-changed'(msg) {
    if (msg.action === 'deleted' && msg.key) dismissSubject(projectSubject(msg.key));
    requirementsView.targetsChanged();   // its projects and workspaces are read again at the next paint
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
    // The automatic re-scan after a member change (server afterMembersChanged) ends here.
    if (msg.workspaceId && WS_RESCAN_ENDS[msg.action]) endWsRescan(msg.workspaceId, WS_RESCAN_ENDS[msg.action], msg.runId || null);
    // A paused one resumed under a new runId: follow that run again.
    if (msg.workspaceId && msg.action === 'rescan-resumed' && msg.runId) resumeWsRescan(msg.workspaceId, msg.runId);
    scheduleOnboardingRefresh();
    refreshAllCounts();
    tmCache.at = 0;
    // A scan run saves its workspace in the background (D13): refetch the list (the Workspaces
    // page repaints itself), then rebuild the New Pipeline picker whenever the SET of workspaces
    // changed — on ANY view: the scan hand-off parks the user on Running, and re-entering New never
    // rebuilds the picker. keepMembers: a still-selected workspace keeps its member rows and branch
    // picks (a half-built workspace run is not reset by another tab's scan).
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
    // The Projects / Workspaces surfaces only call /scopes, which never flushes: repaint them on
    // every action, flush-failed included (§4.7 "surfaced, never swallowed").
    if (currentView() === 'projects') paintProjectCells('metrics', true);
    if (currentView() === 'workspaces') paintWsMetricsRows(true);
    // Only the page GET schedules a flush: reloading it on flush-failed would loop
    // (GET → page-open flush → flush-failed → reload). The chip shows the error from the last load.
    if (msg.action !== 'flush-failed' && currentView() === 'team-metrics') loadTeamMetricsView();
  },
  // A plugin or marketplace changed — another tab, the CLI, or this page's own action (CONTRACT §1.7): re-read while
  // the page is open; never a refresh (SM6). Off the page, the next entry loads anyway.
  'plugins-changed'(msg) {
    requirementsView.importChanged();               // what can import (and its connections) is asked again
    topnavPluginsStale = true;                     // the top bar search reads the lists again on its next open
    if (currentView() === 'marketplace') void marketplacePage.load({ background: true });
  },
  'marketplace-add-changed'(msg) { marketplacePage?.act('marketplaceAddChanged', msg.job); },
  // Team policy (team-policy design §11): discovery, an enable, a publish or a home change
  // elsewhere — refetch the scopes and repaint every open policy surface.
  'team-policy-changed'(msg) {
    scheduleOnboardingRefresh();
    void paintTeamNotice();
    tpCache.at = 0;
    if (currentView() === 'projects') paintProjectCells('policy', true);
    if (currentView() === 'workspaces') paintWsPolicyLines(true);
    if (currentView() === 'team-policy' && !tpState.editing) loadTeamPolicyView();
    if (currentView() === 'settings' && router.currentSettingsTab === 'runs') paintTeamCapsReadout(true);
    if (currentView() === 'marketplace') { void paintPluginsPolicy(true); void marketplacePage?.load(); }
    if (currentView() === 'connectors') refreshMcpSurfaces();   // the MCP strip and the Team set
    if (currentView() === 'new') schedulePolicyLine();
  },

  // Scripts (scripts-workbench §3.3): a store mutation from THIS tab, another tab,
  // the CLI or the chat. The registry is re-scanned on every read server-side, so
  // the only client state to drop is the cached list; an open page refetches.
  'scripts-changed'() {
    state.scriptsList = [];
    gvAgentsDirty = true;          // the composer re-reads /api/agents AND /api/scripts on re-entry (spec §3.3)
    if (router.currentShownView === 'workflows') void gvLoadAgents();
    if (scriptsCtl) scriptsCtl.onChanged();
  },
  // A workflow row written elsewhere (a Chat card's Save, #1126): an OPEN Workflows view re-reads its lists; any
  // other page reloads them on entry anyway (initWorkflows; New run's re-entry refresh).
  'workflows-changed'() { if (router.currentShownView === 'workflows' && gvComposer) void wfvRefreshWorkflows(); },
  'actions-changed'() { refreshRunningActions(); for (const c of actionControllers) c.refresh(); refreshActionsStrips(); },
  // Agent memory (§10, B29): an Ask tool, a REST write or a run that mounted memory changed a
  // scope — the frame means "refetch this scope's view". It is thread-less and seq-less, so it is
  // handled here and never reaches the Ask panel (only `ask-*` frames do). Only
  // an OPEN view of that scope refetches; a closed one reloads on entry anyway. Bursts (an Ask turn
  // remembering five things) are coalesced per scope, and a dirty editor is never clobbered.
  'memory-changed'(msg) {
    const scope = String(msg.scope || '');
    if (scope === 'global' && currentView() === 'settings' && router.currentSettingsTab === 'memory' && memoryControllers.memoryTabCtl) pokeGlobalMemory();
    else if (scope && currentView() === 'projects' && projectPage.projDetail && projectPage.projDetail.memCtl && projectPage.projDetail.memCtl.scopeKey === scope) {
      pokeProjectMemory();
      if (projectPage.projDetail.memView === 'team') pokeProjectTeam();   // a write changes the notes' team states too
    }
  },
  // Team memory (1b): a push, a block, a follow, a seeding or an Undo — refetch the open project's Team view.
  'memory-team-changed'(msg) { if (currentView() === 'projects' && projectPage.projDetail && projectPage.projDetail.teamCtl && projectPage.projDetail.memView === 'team' && projectPage.projDetail.key === msg.projectKey) pokeProjectTeam(); },

  // A diff comment changed — from this tab, another tab, or the Ask assistant's MCP
  // tools (which run in a child process and reach us through the turn). A poke
  // carrying ids only: the open Diff tab refetches its comments and re-renders the
  // CARDS in place, never the diff. Tabs showing another run ignore it.
  'diff-comments-changed'(msg) {
    // COALESCED (pokeOpenDiffTab): an Ask turn writing a dozen comments broadcasts a
    // dozen frames, and each one otherwise costs a comments refetch + repaint.
    if (diffTab.hdCommentState && diffTab.hdCommentState.key === msg.storeKey && diffTab.hdCommentState.id === msg.pipelineId) {
      pokeOpenDiffTab();
    }
  },

  // The server's frame names the project in `action` (emitChanged(type, action)); a null one has nothing to refetch.
  'readiness-changed'(msg) {
    // Repaint whatever shows this project's readiness: the Projects list (chip, open popover) or a settings card.
    const key = msg.action;
    const shown = key && (currentView() === 'projects'
      || [...document.querySelectorAll('.readiness-settings-card')].some((c) => c.dataset.key === key));
    if (shown) void refreshReadiness(key);
  },
  // A project just added evaluated not-ready: one nudge per project, opening its breakdown.
  'readiness-added'(msg) {
    const toast = readinessAddedToast(msg, { run: () => openReadinessBreakdown(msg.projectKey) });
    if (toast) notify(toast);
  },

  'project-sync-changed'(msg) {
    const v = currentView();
    if (v === 'projects' || v === 'workspaces') void refreshSyncChips();
    // GET /api/sync (no network). Not while this form's own Sync POST is in flight (its answer is
    // authoritative), not in workspace mode, and '' (auto) is a valid base.
    if (v === 'new' && state.runTarget !== 'workspace' && !state.sync.busy && syncApplies() && effectiveBase()) void refreshSyncStatusQuiet();
  },
};
FRAMES['agentgen-done'] = FRAMES['agentgen-error'] = FRAMES['agentgen-progress'];
FRAMES['notifications-changed'] = FRAMES.notification;

/** Frames that go by the start of their type: one part of the page reads the whole family. */
const FRAME_FAMILIES = [
  // Design frames are tagged by designId + buildId (no runId) and reach every socket: the Design view keeps the
  // open stage and the Activity menu its rows.
  ['design-', (msg) => { designStudio?.studio.pushFrame(msg); chatPage.chatHome?.pushDesignFrame(msg); if (msg.type === 'design-build' && designActivity.frame(msg)) updateNavCounts(); }],

  // Ask Worca frames are tagged by threadId (job frames also carry messageId +
  // seq) and ride the same broadcast socket.
  ['ask-', (msg) => {
    alerts.onAskFrame(msg);   // a card waiting for an OK, in any chat (the panel only applies the open one)
    awayScreensaver?.onAskFrame(msg);   // chat turns and proposals it counts
    chatPage.askPanel?.pushServerFrame(msg);
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);   // chat flow C10: a run or a card of the chat beside it moved: its follows
    wfvChat?.pushFrame(msg);          // the Workflows chat keeps only its own composer thread's frames
    designStudio?.studio.pushAskFrame(msg);   // the open design chat's dock keeps only its own thread's frames
    // D12: a settled chat turn moves the combined spend — repaint the sidebar
    // indicator and, when open, the Statistics view. ask-error included: an
    // error turn that saw a result frame carries recorded spend. refreshBudget
    // here is REQUIRED, not a nicety — the budget tick only refetches while
    // pipelines are live, so chat-only spend would otherwise stay stale.
    if (msg.type === 'ask-done' || msg.type === 'ask-error') {
      scheduleOnboardingRefresh();   // the first thread ticks "Ask about a run in Chat"
      refreshBudget();
      if (currentView() === 'stats') loadStatsView();
    }
  }],
  // Bench frames are tagged by benchId (not runId) and ride the same broadcast
  // socket.
  ['scriptbench-', (msg) => { if (scriptsCtl) scriptsCtl.onFrame(msg); }],
  // Terminal frames are tagged by sessionId (#573); the pane keeps its own.
  ['term-', (msg) => { terminalTool?.onFrame(msg); }],
  // Action frames are tagged by instanceId (not runId); each controller keeps its own run's.
  ['action-', (msg) => { for (const c of actionControllers) c.onFrame(msg); }],
];

// A 'subagent' delta attaches to an existing run; it must never MATERIALIZE one.
// A sub-agent with no parent run is meaningless, and auto-creating a card here is
// exactly what produced the phantom "(untitled)" pipeline. Other event types may
// legitimately create a card for a run this tab didn't start (CLI / another tab),
// and `state` snapshots reconcile r.subAgents anyway, so nothing is lost.
// Neither a sub-agent delta, a skills update, nor a question resolution may
// MATERIALIZE a run: each only attaches to one this tab already knows. (A
// resolution for an unknown run is meaningless, and auto-creating a card would
// resurrect the phantom.)
const ATTACH_ONLY = new Set(['subagent', 'stepskills', 'stepgraphify', 'question-resolved', 'night-decision']);

/** What a frame does to the run it names; afterRunFrame follows each of them, and any other type too. */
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
  // A session trace record was written (session groups): the Sessions tab's report is stale (Task 58).
  sessionHost: (r) => { r.sessionSeq = (r.sessionSeq || 0) + 1; },
};

function handleServerMessage(msg) {
  if (!msg || !msg.type) return;
  // Why: First: a handler's list re-read must not join a request asked before the change.
  if (/-changed$/.test(msg.type) || DEDUP_RESET_FRAMES.has(msg.type)) { try { window.fetch?.dedupInvalidate?.(); } catch { /* not wrapped */ } }

  if (Object.hasOwn(FRAMES, msg.type)) { FRAMES[msg.type](msg); return; }
  const family = typeof msg.type === 'string' ? FRAME_FAMILIES.find(([prefix]) => msg.type.startsWith(prefix)) : null;
  if (family) { family[1](msg); return; }

  if (msg.runId && wsRescans.size) pokeWsRescanRun(msg.runId);   // a followed workspace re-scan run
  if (!msg.runId) return;   // from here on: a frame of one run
  if (msg.type === 'run-created') { onRunCreated(msg); return; }
  if (ATTACH_ONLY.has(msg.type) && !runs.has(msg.runId)) return;
  // The size of the run list this frame finds, or -1 when its run is not in it yet: upsertRun can add the run, and can
  // drop an older paused copy of it.
  const heldRuns = runs.has(msg.runId) ? runs.size : -1;
  const r = upsertRun({ runId: msg.runId });
  // A reconnect re-subscribes and the server replays the run's buffer: skip what this page
  // already applied, or every earlier log line shows twice (ws-seq.mjs).
  if (alreadyApplied(r, msg)) return;

  if (Object.hasOwn(RUN_FRAMES, msg.type)) RUN_FRAMES[msg.type](r, msg);
  afterRunFrame(msg, heldRuns);
}

// Run birth announcement: carries the metadata hello would have sent (projectDir,
// kind, workspace attribution, member names) so a run started by ANOTHER tab or
// the CLI doesn't render "(no project)" until the next reload.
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

/** What every run frame moves besides its run: the badges, the sidebar rows, those that listen, and the page on screen. */
function afterRunFrame(msg, heldRuns) {
  // Log lines come by the hundred: one moves a badge only when it changed which runs this tab holds.
  const badges = msg.type !== 'log' || runs.size !== heldRuns;
  if (badges) updateNavCounts();
  // If the user is already on the Runs view, repaint its list now.
  // Without this, a run this tab didn't start (begun in another tab or via the
  // /worca CLI — the server sends `hello` only once per socket and broadcasts
  // later runs purely as tagged events) would bump the nav badge but never
  // render a row until the user navigated away and back. renderRunningView
  // coalesces into one signature-diffed list paint, so this is cheap + idempotent.
  if (badges) renderPipelineTabs();   // keep sidebar child rows + roll-up live from ANY view
  pokeAskRuns(msg.runId, msg.type);
  // §5.9. Every frame repaints the open detail through the ONE entry point
  // renderRunningView owns (C11) — except `log`, which arrives at log speed and
  // has already been handled line-by-line by onLog's mirror above. Without
  // `skipDetail` a single log line would rebuild `.rd-meta`, both banners, the
  // graph adapter and the question guard, which is exactly the jank the
  // incremental append exists to avoid.
  if (inRunsView()) renderRunningView({ skipDetail: msg.type === 'log' });
  // The group page follows its members' frames (not log lines: each paint rebuilds the Runs table, dropping focus).
  if (msg.type !== 'log' && router.currentShownView === 'group') scheduleGroupPagePaint();
}

// hello greeting carries the server's authoritative run list. We upsert each
// into our map, backfill-subscribe to non-terminal runs whose buffer we don't
// yet have, and refresh whatever view is showing.
function onHello(msg, { historyAsked = false } = {}) {
  const ws = state.ws;
  const list = Array.isArray(msg.runs) ? msg.runs : [];
  const rebooted = !!(msg.bootId && state.serverBootId && state.serverBootId !== msg.bootId);
  noteBoot(state, msg.bootId, runs);   // a restarted server numbers run events from 1 again
  applyServerMock(msg.serverMock);     // every hello: a restarted server may have changed mode
  if (msg.flags) applyFlags(msg.flags);  // every hello: a frame missed while the socket was down, or a restart with a new WORCA_FLAGS
  if (msg.git) applyGit(msg.git);   // every hello: git may have been installed meanwhile
  // A restarted server lists only the runs IT started, and nothing below drops the old ones: mark
  // every entry stale, and the upserts below clear the ones it lists. The saved run's bar skips a
  // stale entry (hdPipelineRun), which would otherwise offer a Pause / Stop the server answers
  // "unknown runId" to and hide the run's working Resume.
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
    // A pause settled elsewhere while this tab's socket was down (a CLI stop): no done frame will close its alert.
    const pauseEnded = prev?.status === 'paused' && RD_TERMINAL.includes(r0.status);
    // A finish this tab MISSED (socket down, laptop asleep, a throttled tab): a reconnect hello lists the run already
    // terminal, and no done frame will ever come (terminal runs are never subscribed below). Only a run the tab held
    // as live, or a new copy that supersedes a paused one it held (a scheduled resume, #792) — never a finished run
    // the tab never knew, and never on the first hello, which acknowledges every finished run above.
    // Read BEFORE the upsert: it overwrites prev's status and drops the superseded copy.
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
      // #1450: the model a confirmation pause waits on, a usage limit's scope and model (reset when absent).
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
    // Seed the run's stepper from the hello summary so the live card resolves
    // sub-agents to their real nodes BEFORE any subagent delta paints — closing
    // the window where r.stepper is null and nothing can be resolved.
    if (r0.stepper && rr.stepper == null) rr.stepper = r0.stepper;
    // The one terminal path a live finish takes: finished-unread (lingering), the finish time, History's refresh.
    if (missedFinish && isPipelineRun(rr)) finishRun(rr, r0.status);
    // Already pending when the page loaded: it counts on the badge but never notifies. A reconnect
    // hello can list a wait raised while the socket was down, so it notifies; one this tab has
    // already seen is deduplicated by tag, and so is the subscribe replay below.
    if (question) alerts.onQuestion(alertRun(rr), question, { backfill: firstHello });
    // Answered while the socket was down: the upsert cleared it without a question-resolved frame.
    else if (prevQuestion && prevQuestion.id != null) alerts.onResolved(alertRun(rr), { id: prevQuestion.id });
    // A pause is a wait too, under the same backfill rule.
    if (r0.status === 'paused' && !question) alerts.onPaused(alertRun(rr), r0.pauseReason, { backfill: firstHello });
    else if (pauseEnded) {
      alerts.onResolved(alertRun(rr));
      rr.finishedAtMs = null;   // the time of the pause, not of the end
    }

    const nonTerminal =
      r0.status === 'starting' || r0.status === 'running' || r0.status === 'pausing' ||
      r0.status === 'paused' || (question != null);
    // Why: A paused run replays too: without it a reload shows the run with no log, branch or steps.
    if (nonTerminal && ws && state.wsReady && !state.helloSubscribed.has(r0.runId)) {
      state.helloSubscribed.add(r0.runId);
      try {
        ws.send(JSON.stringify({ type: 'subscribe', runId: r0.runId }));
      } catch {
        /* ignore */
      }
    }
    // Terminal runs (done|error|stopped) are simply excluded from liveRuns().
  }
  // A finished agent generation is left out of the list, and no frame moves the entry of one that ends: one the list no
  // longer names is over.
  const listed = new Set(list.map((r0) => r0?.runId));
  for (const r of [...runs.values()]) if (r.kind === 'agentgen' && !listed.has(r.runId)) runs.delete(r.runId);
  // A restarted server never re-listed these: a run the old process was running died with it. Without this it reads
  // as running (spinner, live cost) until a page reload; History (reloaded below) has its real state. A paused run
  // keeps its pause: the new server can resume it.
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
  designStudio?.studio.onHello({ rebooted });    // the open design chat: its stage re-mints, its dock and pictures reload
  chatPage.chatHome?.onHello();                           // the Chat home's Your designs list reloads while it shows
  designActivity.hello(msg.design);              // Activity's builds, paused ones too (refreshAllCounts below repaints)

  // diff-comments-changed is a plain global broadcast with no per-socket buffer
  // (onDiffCommentsChanged in ui/server.mjs), so any comment written while the socket was down is
  // simply lost. `hello` is the fresh-socket hook — the same one the backfill
  // subscribes ride — so replay the open Diff tab's poke here. Coalesced, so a
  // reconnect that lands mid-burst still costs one pass.
  if (diffTab.hdCommentState) pokeOpenDiffTab();

  refreshAllCounts();
  refreshBudget();
  const cur = currentView();
  if (inRunsView(cur)) renderRunningView();
  // Background-load history on the first connect so the PR states populate even
  // when boot lands on another view (e.g. New pipeline). Reconnects
  // skip this; an open Runs view still re-loads to refresh its data.
  const first = firstHistoryAsk();
  if (inRunsView(cur) || first) { loadHistoryView(); void loadRunGroups(); }
  // Elsewhere only when its rows can be outdated: only a saved row can say a parked run has since ended (#1659). Read
  // at once: a hello comes once a connection, never in a burst.
  else if (!historyAsked && historyMayBeOutdated()) { loadHistoryView({ force: true }); void loadRunGroups(); }
}

// ---------------------------------------------------------------------------
// Pipeline Composer — /api/workflows + /api/agents client wrappers
// ---------------------------------------------------------------------------
async function fetchAgents() {
  try {
    const res = await fetch('/api/agents');
    if (!res.ok) return null;
    return await safeJson(res);
  } catch {
    return null; // composer falls back to the embedded registry
  }
}

/** Every saved workflow; a list that could not be read is an empty one here. */
async function listWorkflows() { return (await listWorkflowsApi()) || []; }

// ---------------------------------------------------------------------------
// Workflows view (full screen: canvas + Library + composer chat). The composer
// engine (graph/composer.mjs) mounts ONCE in initWorkflows() and survives leaving
// the view; workflowsExit() suspends its document listeners and closes the sheet,
// so Delete/arrows/⌘Z never edit the graph from another view (a PR #359 bug).
// ---------------------------------------------------------------------------
let gvComposer = null;
let gvAgents = [];          // placeable registry   (GET /api/agents)
let gvAgentsAll = [];       // every agent           (GET /api/agents?all=1): ports source + Library
let gvScripts = [];         // script registry       (GET /api/scripts)
let gvPortsFn = portsFnFor({});
// Set by every agent/script mutation; the next entry (or the live view, see invalidateAgentCaches) reloads.
let gvAgentsDirty = false;
let wfvShell = null;
let wfvLibrary = null;
let wfvReturn = 'chat';     // Back: the address the user came from (showView records it); Chat is the home (worca Chat U5)
let wfvSheet = '';          // '' | 'agent' | 'agent-new' | 'script'
let wfvRuntimes = null;     // the script runtime probe (GET /api/scripts/runtimes), read once: the Library's "python not found" chip
let wfvChat = null;         // the composer chat dock (workflows/chat-dock.mjs), mounted with the view
const WFV_SESSION = mintId('cs_');   // this page load's composer session: the chat applies only cards stamped with it
const wfvPendingDraft = { agent: null, script: null, build: null };   // a chat draft's Edit… (and Ask's graph card's Open in Workflows), handed to the route it opens
let wfvOpens = 0, wfvRevealId = '';   // how often the canvas was asked for; a chat card's Open (#1126): routeWorkflows shows this saved row in the Library once
const gvNewIds = new Set(); // workflows imported this page session (a NEW pill until reload)
// A saved workflow id, by the server's own rule (workflows.mjs isSafeWorkflowId): a minted `wf_<slug>` (no
// length cap), a plugin's `wfp_<plugin>_<slug>`, or any safe id a POST /api/workflows body kept (`myflow`).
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
  // defaultEngine: the harness a run starts on when nothing else names one (GET /api/run-defaults, no project), where
  // the Workflows picker's inherit and soft picks run.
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
    // 422 = the shared validator's issues, rendered verbatim by the dialog.
    if (!ok) return { ok: false, status, issues: d.issues || d.errors, error: status ? d.error : refusalText(0), id: d.id };
    setTimeout(() => void wfvVersions.refresh(), 0);
    return { ok: true, workflow: d.workflow || d };
  },
  ...workflowVersionsApi({ fetch: (...a) => fetch(...a) }),   // versionsRead, versions, saveVersion, useVersion, restoreRevision
  // {ok, error} — the refusal string comes from the JSON body, because every
  // delete this API can refuse (the built-in, a 404, a 409) says WHY there and
  // the user has to read it (MAJ-17).
  deleteWorkflow: async (id) => {
    try {
      const res = await fetch(`/api/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) return { ok: true };
      const d = await safeJson(res);
      return { ok: false, status: res.status, error: (d && d.error) || `delete failed (${res.status})` };
    } catch { return { ok: false, status: 0, error: refusalText(0) }; }
  },
  // Import a JSON export (#421). 422 carries the shared validator's issues plus
  // `summary` (the one-line "agents you do not have" fold) when that is the cause.
  // dryRun: validate + list the script commands, write nothing (D18). acceptScripts: the user SAW them and
  // agreed — the server refuses a command-carrying graph without the literal true (409 SCRIPTS_UNCONFIRMED).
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
  // Only an ok answer is kept: a transient failure would hide the "python not found" chip for the page's life.
  const runtimes = wfvRuntimes || await scriptsApi.runtimes().then((r) => (r.ok ? (wfvRuntimes = r.data) : {}), () => ({}));
  try {
    const [pal, all, cfg, scripts] = await Promise.all([gvApi.agents(), gvApi.agentsAll(), gvApi.config(), gvApi.scripts()]);
    gvAgentsDirty = false;                       // cleared only on a SUCCESSFUL load
    gvAgents = pal; gvAgentsAll = all; gvScripts = scripts;
    gvPortsFn = portsFnFor(indexByKey(all), indexByKey(scripts));
    gvComposer.setModels(cfg);
    gvComposer.setAgents(indexByKey(pal));
    gvComposer.setScripts(indexByKey(scripts));
    gvComposer.setReady(true);
    wfvLibrary?.setData({ agents: all, scripts, runtimes, loadError: '' });
  } catch {
    gvComposer.setReady(false);                  // Save stays disabled without a registry
    wfvLibrary?.setData({ loadError: 'Couldn’t load agents. ', retry: () => { void gvLoadAgents(); } });
  }
}

// After any agent mutation: drop the new-pipeline config registry memo
// (getAgentsApi), so it refetches on demand.
/** Resolves when the open Workflows view has reloaded its registry (at once off the view: it reloads on re-entry). */
function invalidateAgentCaches() {
  state.agents = {};
  gvAgentsDirty = true;           // the composer re-reads /api/agents on re-entry
  return gvComposer && router.currentShownView === 'workflows' ? gvLoadAgents() : Promise.resolve();
}

async function wfvRefreshWorkflows() {
  scheduleOnboardingRefresh();                   // a user-saved workflow ticks "Shape your own workflow"
  const [rows, archived] = await Promise.all([gvApi.listWorkflows(), gvApi.listArchived()]);
  gvComposer?.setSavedDomains([...new Set(rows.map((w) => w.domain || 'general'))].sort());
  wfvLibrary?.setData({ workflows: rows, archived, newIds: gvNewIds });
  void loadHomePins();                           // the Library ⋯ and Workflows menu labels follow the viewer's pins
}

/** Show a saved workflow in the Library (#1126): re-read the list first — highlight() finds the row's folder in the
 *  data it holds, and a row saved since the last read would open none — then open the Library on Workflows and let
 *  highlight open the row's domain folder and flash it. */
async function wfvRevealWorkflow(id) {
  await wfvRefreshWorkflows();
  wfvShellActions().openLibrary('workflows');
  wfvLibrary?.highlight('workflow', id);
}

/** Mount the engine + chrome ONCE. Resolves true on the first mount. */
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
    highlight: scriptHighlight,   // a script card's command/code params get the real editor
    notify: (o) => notify(o),
    allLevels: true,              // every setting at every interface level (D5)
    // The 380px Library overlay + its 8px edge + 8px air, while a useful 200px band stays beside it. On a phone the
    // overlay covers the stage, and a fit into the 1px left over shrank the graph to a dot: fit the whole stage then.
    insetRight: () => {
      if (!(window.innerWidth <= 760 && wfvLibrary && wfvLibrary.isOpen())) return 0;
      const stageW = gvComposer ? gvComposer.view.stage.getBoundingClientRect().width : 0;
      return stageW - 396 >= 200 ? 396 : 0;
    },
  });
  gvComposer.mount();
  gvComposer.hooks.onSaved = () => { void wfvRefreshWorkflows(); };
  // MAJ-6: New canvas, a Library row's Open and a chat build replace the canvas AND clear the undo ring.
  gvComposer.hooks.confirmDiscard = () => confirmModal({
    title: 'Discard unsaved changes?',
    message: 'This pipeline has edits you have not saved.\n\nReplacing the canvas discards them and clears the undo history.',
    confirmLabel: 'Discard',
    danger: true,
  });
  wfvLibrary = createLibrary({ doc: document, host: els.library, actions: wfvLibraryActions() });
  wfvShell = createWorkflowsShell({ doc: document, els: { ...els, inspector: insBody }, composer: gvComposer, actions: wfvShellActions() });
  wfvVersions.mount();   // the Canvas · Versions · Tests switch, Save version, the version line (versions-app.mjs)
  wfvChat = createChatDock({
    doc: document, host: els.chat, composer: gvComposer, sessionId: WFV_SESSION,
    fetch: (...a) => fetch(...a),
    sendWs: (obj) => { const sock = state.ws; if (sock && state.wsReady) { try { sock.send(JSON.stringify(obj)); } catch { /* ignore */ } } },
    storage: (() => { try { return window.localStorage; } catch { return null; } })(),
    renderMarkdown: (text, mount) => {
      const out = hdMarkdown.render(text);
      if (out && out.kind === 'md') { mount.classList.add('ask-md'); mount.replaceChildren(out.frag); return; }
      mount.textContent = text;
      if (!hdMarkdown.isReady() && !hdMarkdown.isFailed()) void hdMarkdown.ensure().then((ok) => { if (ok) wfvChat?.repaint(); });
    },
    actions: wfvChatActions(),
    canvas: () => wfvChatCanvas(),
    stage: els.stage, cluster: document.getElementById('wfv-br'), beside: [els.add, els.autolayout?.parentElement],   // fit the stage; lift the bars clear
    confirm: (o) => confirmModal(o),                    // New chat asks before it leaves unsaved drafts behind
    // Each rejects when its list could not be read: the dock drops a pinned project or workspace only on a list that loaded.
    // Why: Must reject on a failed read: an empty list makes the chat drop its pinned project or workspace.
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
    // The Scripts controller owns Escape inside its own host (leaveDetail); the sheet's head is ours.
    if (wfvSheet === 'script' && el.scriptsHost && el.scriptsHost.contains(ev.target)) return;
    // A code editor's Escape is its own: it arms the next Tab to leave the field (code-editor.mjs), the one way out
    // of a field whose Tab indents — closing or asking here (Cancel puts the caret back) would trap the keyboard.
    if (ev.target && ev.target.closest && ev.target.closest('.code-editor')) return;
    // The confirm is up and Tab left it for the sheet (it traps no focus): its own document listener answers this
    // Escape — asking again would stack a second question on it.
    if (el.confirmModal && !el.confirmModal.classList.contains('hidden')) return;
    ev.preventDefault();
    // This Escape is the sheet's alone: the "Discard changes" confirm it may open listens on the document, where the
    // same keydown, bubbling on, would answer it Cancel at once.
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

// Workflow versions and tests (plans/workflow-tests-plan.md, part2): the Versions and Tests pages' controllers.
const wfvVersions = createWorkflowVersions({ doc: document, win: window, composer: () => gvComposer, api: gvApi,
  confirmModal, tests: () => wfvTests });
const wfvTests = createWorkflowTests({ doc: document, win: window, fetch: (...a) => fetch(...a), composer: () => gvComposer,
  api: gvApi, versions: () => wfvVersions, currentView, confirmModal, openNewPipeline, hdMarkdown,
  mock: () => serverMock.on, runPageShows: (pid) => !!historyDetail.histDetailState && historyDetail.histDetailState.id === pid });

function wfvShellActions() {
  return {
    // The model picker's readiness (status words, broker locks) and its Add model on a harness.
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
    // Why: Export reads the saved row by its id: edits not saved yet would be missing from the file.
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
      // The chat's cards follow the canvas (an inline Undo stands down after ⌘Z or an own edit): repaint them on EVERY
      // commit, before the Library's early return below.
      wfvChat?.repaint();
      // Every commit re-renders the engine; repaint the Library ONLY when what it shows changed (a full Library
      // repaint rebuilds every row and thumbnail, resets its scroll and drops a keyboard user's focus).
      const placed = gvComposer.placedKinds().filter((k) => k === 'task' || k === 'end').sort().join(',');
      const openId = gvComposer.template().id || '';
      if (placed === wfvLibSig.placed && openId === wfvLibSig.openId) return;
      wfvLibSig = { placed, openId };
      wfvLibrary?.setData({ placedKinds: gvComposer.placedKinds(), openId });
    },
  };
}
let wfvLibSig = { placed: null, openId: null };

/** What the composer chat sends with EVERY message (D11): the open canvas, its document token, the selection. */
function wfvChatCanvas() {
  const t = gvComposer.serialize();
  return { sessionId: WFV_SESSION, docToken: gvComposer.docToken(), dirty: gvComposer.isDirty(), selection: gvComposer.selection(),
    graph: { id: t.id || '', name: t.name || '', domain: t.domain || '', nodes: t.nodes, wires: t.wires } };
}

function wfvChatActions() {
  return {
    notify: (o) => notify(o),
    reloadRegistry: () => gvLoadAgents(),
    // (key, kind): 'agent' or 'script' narrows the lookup; a build's draft list holds bare keys, so kind may be absent.
    libraryHas: (key, kind) => (kind !== 'script' && gvAgentsAll.some((a) => a.key === key)) || (kind !== 'agent' && gvScripts.some((s) => s.key === key)),
    openAgentDraft: (d) => openAgentDraft({ meta: { ...(d.meta || {}), key: d.key }, markdown: d.markdown || '' }),
    openScriptDraft: (d) => openScriptDraft({ meta: { ...(d.meta || {}), key: d.key }, source: d.source || '', sourceWin32: d.sourceWin32 || null, cases: d.cases || [] }),
    saveAgentDraft: async (d) => {
      try {
        const res = await fetch('/api/agents', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ meta: coerceDraftIcon({ ...(d.meta || {}), key: d.key }), markdown: d.markdown || '' }) });
        const data = await safeJson(res);
        if (!res.ok) return { ok: false, status: res.status, error: data.error || `HTTP ${res.status}` };
        await invalidateAgentCaches();             // the Library row exists before it is shown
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
      await gvLoadAgents();                        // the Library row exists before it is shown
      wfvLibrary?.highlight('script', key);
      return { ok: true, key };
    },
  };
}

/** Ask Worca's draft and graph cards (ask-composer-cards.mjs): the Workflows chat's save and editor actions, plus Open
 *  in Workflows for a graph nobody saved yet. Ask reads the library itself (libraryHas here is empty off the view). */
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

/** Ask's graph card → the canvas as a NEW unsaved workflow (the composer's Apply: loadDraft after the discard prompt),
 *  handed to routeWorkflows through wfvPendingDraft.build, like a draft's Edit…. */
async function openBuildFromAsk(build) {
  wfvPendingDraft.build = build;
  if (location.hash.slice(1) === 'workflows' && gvComposer) await routeWorkflows('');
  else location.hash = 'workflows';
}

/** Open a saved workflow on the canvas (#1127): the user's own in place (Edit: Save changes it); a built-in or plugin one,
 *  or any row with `copy`, as a new unsaved copy (Use as template). Asks before discarding (an open example, the canvas), and
 *  says why when the row cannot be read — never nothing. Resolves null when the row cannot be read, else whether it opened. */
async function wfvOpenSaved(id, { copy = false } = {}) {
  const mine = wfvOpens += 1, full = await gvApi.readWorkflow(id).catch(() => null);   // a refused fetch: say so below
  if (!full) {
    notify({ tone: 'err', title: 'Could not open the workflow', detail: `"${id}" was deleted or renamed, or Worca did not answer.` });
    return null;
  }
  if (mine !== wfvOpens || !(await wfvTests.guardOpen(copy ? null : id))) return false;   // the last open wins
  const opened = copy || isBuiltinWorkflow(full) ? await gvComposer.openCopy(full) : await gvComposer.openTemplate(full);
  if (opened) gvComposer.fit();
  return Boolean(opened);
}

/** Route the view's param (D6). In-view hops (sheet ↔ canvas, tab ↔ tab) only route. */
async function routeWorkflows(param = '') {
  const [head, ...rest] = String(param || '').split('/');
  const sub = rest.join('/');
  if (head === 'agents') {
    // `new/<x>` is the wizard too: an old #agent-create/<x> keeps its tail (MOVED_ROUTES), never agent "new".
    if (sub === 'new' || sub.startsWith('new/')) { const draft = wfvPendingDraft.agent; wfvPendingDraft.agent = null; wfvOpenSheet('agent-new', { draft }); return; }
    if (sub) { const [key, mode] = sub.split('/'); wfvOpenSheet('agent', { key, edit: mode === 'edit' }); return; }
    wfvCloseSheet();
    wfvShellActions().openLibrary('agents');
    return;
  }
  if (head === 'scripts') {
    if (sub) {
      const isNew = sub === 'new' || sub.startsWith('new/');      // a chat draft opens at `new/<runtime>` (C3)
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
  // Ask's graph card (Open in Workflows): a NEW unsaved workflow, after the discard prompt — the composer's Apply.
  if (!head && wfvPendingDraft.build) {
    const build = wfvPendingDraft.build; wfvOpens += 1;
    wfvPendingDraft.build = null;
    await gvLoadAgents();                          // drafts the card saved from the chat are placeable now
    // Why: loadDraft replaces the canvas unasked: without this question, unsaved edits are lost.
    if (await gvComposer.guardDiscard()) { gvComposer.loadDraft(build); gvComposer.fit(); }
    return;
  }
  if (!head) return;
  // Any other head names a saved workflow (Ask's "Open in Workflows", the top-bar search, a bookmark): open it as its Library row does (a built-in as a copy, #1127)
  // and normalise the hash, or say why not — never nothing.
  const reveal = wfvRevealId === head;            // a chat card asked for this row (openWorkflowFromAsk reveal)
  wfvRevealId = '';
  try { window.history.replaceState(null, '', '#workflows'); } catch { /* sandboxed */ }
  if (!WF_ID_RE.test(head)) {
    notify({ tone: 'err', title: 'Could not open the workflow', detail: `"${head}" is not a workflow id or a Workflows address.` });
    return;
  }
  const opened = await wfvOpenSaved(head);
  if (reveal && opened !== null) await wfvRevealWorkflow(head);   // also when the discard prompt kept the canvas (D2)
  wfvTests.route(head, sub, opened);   // #workflows/<id>/tests[/<example>|/run/<test>] (tests-app.mjs)
}

async function enterWorkflowsView(param = '', prevView = '') {
  // An in-view hop (sheet <-> canvas, tab <-> tab, #workflows/<id>) only routes: initWorkflows() would refetch
  // both workflow lists and repaint the whole Library on every hop. While the view is open, agent and script
  // writes reload the registry themselves (invalidateAgentCaches, the scripts-changed frame).
  if (prevView === 'workflows' && gvComposer) { await routeWorkflows(param); return; }
  const first = await initWorkflows();
  if (!first) gvComposer.fit();
  await routeWorkflows(param);
  void wfvTests.refresh();   // frames skip a Tests page hidden behind another view: a shown one catches up on re-entry
}

// Where focus goes back when the sheet closes: the opener's id, or a Library control's focus key.
let wfvSheetOpener = null;

function wfvOpenSheet(pane, opts = {}) {
  const els = wfvEls();
  if (wfvSheet && wfvSheet !== pane) wfvTearDownPane(wfvSheet);
  if (!wfvSheet) {
    // A modal sheet (role=dialog, aria-modal): remember the opener, and take the canvas, its bars, the chat
    // (all inside #wfv-stage) and the Library out of reach — no Tab, no click, no screen reader behind the scrim.
    const a = document.activeElement;
    wfvSheetOpener = a && a !== document.body && !els.sheet.contains(a) ? { id: a.id || '', focusKey: (a.dataset && a.dataset.focusKey) || '' } : null;
    for (const n of [els.stage, els.library]) n?.setAttribute('inert', '');
  }
  wfvSheet = pane;
  for (const p of els.sheet.querySelectorAll('.wfv-pane')) p.hidden = p.dataset.pane !== pane;
  els.sheet.hidden = false;
  wfvShell?.closePopovers();
  gvComposer.suspend();                          // the canvas keyboard stands down under the sheet
  let painted = null;
  if (pane === 'agent-new') { els.sheetTitle.textContent = 'New agent'; painted = enterAgentWizard(opts); }
  else if (pane === 'agent') { els.sheetTitle.textContent = 'Agent'; painted = openAgentSheet(opts.key, { edit: !!opts.edit }); }
  else if (pane === 'script') { els.sheetTitle.textContent = 'Script'; mountScriptsView(opts.param || '', { draft: opts.draft || null }); }
  wfvFocusSheet(pane, painted);
}

/** Focus moves INTO the sheet: its Close button at once (Escape and Tab work while the pane loads), then the
 *  pane's first visible field once it has painted — unless the user has moved focus meanwhile. */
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

/** Focus a repaint or a step change dropped — on <body>, or on a control now hidden (Chrome then drops it to <body>,
 *  where Escape no longer reaches the sheet) — moves to `to`, else to the sheet's Close. A live control keeps it. */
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
  const agentKey = agentsPage.agentSheetKey;   // the teardown clears it
  wfvSheet = '';
  wfvTearDownPane(pane);
  setAgentsMsg('', '');
  const els = wfvEls();
  // Focus is handed back when it was in the sheet or is already lost: on <body> or the view around the sheet, or
  // on a control that went away or a closing dialog hid (Delete's confirm). A live control the user moved to keeps it.
  const lost = (a) => !a || a.contains(els.sheet) || els.sheet.contains(a) || !a.isConnected || !!a.closest('[hidden], .hidden');
  const hadFocus = lost(document.activeElement);
  els.sheet.hidden = true;
  for (const n of [els.stage, els.library]) n?.removeAttribute('inert');
  const opener = wfvSheetOpener;
  wfvSheetOpener = null;
  if (router.currentShownView === 'workflows') gvComposer?.resume();
  if (!hadFocus || router.currentShownView !== 'workflows') return;
  // Focus returns to the opener: by id, else a Library control by its focus key (the Library may have
  // repainted meanwhile; render(key) finds the new node) unless that row is the agent just deleted (its repaint
  // is on its way and would drop the focus again), else the Library toggle — never <body>.
  const gone = pane === 'agent' && agentKey && !agentsPage.hasAgent(agentKey);
  const byId = opener && opener.id ? document.getElementById(opener.id) : null;
  if (byId && !byId.closest('[hidden], .hidden')) byId.focus();
  else if (opener && opener.focusKey && wfvLibrary?.isOpen() && !(gone && `${opener.focusKey}:`.startsWith(`agent:${agentKey}:`))) wfvLibrary.render(opener.focusKey);
  if (lost(document.activeElement)) els.libToggle?.focus();
}

/** What closing the sheet now would throw away, as the confirm's message ('' = nothing): a script with unsaved
 *  changes, an agent card editor someone changed, or the wizard while it generates or shows its generated draft
 *  (closing tears the wizard down: leaveAgentWizard — so it is at step 1 whenever another sheet,
 *  or none, is open). An untouched sheet closes at once. */
function wfvSheetLoss() {
  if (wfvSheet === 'script' && scriptsCtl && scriptsCtl.isDirty()) return 'This script has unsaved changes. Leave the page and discard them?';
  if (wfvSheet === 'agent' && agentSheetDirty()) return 'This agent has unsaved changes. Leave and discard them?';
  return agentWizardLoss();
}

/** × and Escape ask first when closing would lose work; Cancel keeps the sheet, the work and the caret (modalShell
 *  restores no focus). The wizard's own Cancel and the card editor's Cancel stay explicit discards. */
async function wfvRequestCloseSheet() {
  const loss = wfvSheetLoss();
  if (loss) {
    const back = document.activeElement;
    const ok = await confirmModal({ title: 'Discard changes', message: loss, confirmLabel: 'Discard', danger: true });
    // Back where it was — or, when that control hid meanwhile (a generation finished under the confirm), the Close.
    if (!ok) { back.focus(); wfvRefocus(); return; }
  }
  wfvGoCanvas();
}

/** Back to the bare canvas. A sheet opened WITHOUT a hash change (a chat draft's Edit…) leaves the hash at
 *  #workflows, where assigning it again fires no hashchange — close the sheet directly then. */
function wfvGoCanvas() {
  if (location.hash.slice(1) === 'workflows') wfvCloseSheet();
  else location.hash = 'workflows';
}

// The headless-Chrome probe seam (tools/verify-composer-cdp.mjs): the live engine and its view.
if (typeof window !== 'undefined') window.__gv = () => (gvComposer ? { c: gvComposer, v: gvComposer.view } : null);
if (typeof window !== 'undefined') window.__gvImport = (obj) => gvImportWorkflowObject(obj);   // test seam for the Import dialog
if (typeof window !== 'undefined') window.__wfv = { chatActions: () => wfvChatActions(), routeWorkflows, wfvOpenSheet, wfvCloseSheet, openAgentDraft, openScriptDraft, openBuildFromAsk, sheet: () => wfvSheet, library: () => wfvLibrary, chat: () => wfvChat, session: WFV_SESSION };

// Leave-guard: the engine stays MOUNTED (DOM + undo ring), its document listeners go, the sheet closes.
function workflowsExit() {
  wfvCloseSheet();
  wfvShell?.closePopovers();
  // The save dialog is modal (showModal): left open in the hidden view it would keep every other page inert.
  for (const d of document.querySelectorAll('#wfv-dialog-host dialog[open]')) {
    if (typeof d.close === 'function') d.close(); else d.removeAttribute('open');
  }
  // Why: Last: closing the sheet resumes the canvas; left on, Delete in another view edits the graph.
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
    // #1127: a row of the user's opens to Edit (Save changes it); Use as template opens any row as a new unsaved copy.
    editWorkflow: (id) => wfvOpenSaved(id),
    useAsTemplate: (id) => wfvOpenSaved(id, { copy: true }),
    ...wfvVersions.libraryActions(wfvOpenSaved),   // openVersions, versionsEnabled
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
      // Permanent, and the archived list shows at every level now (D5): ask first, as deleteWorkflow does.
      const ok = await confirmModal({ title: 'Delete pipeline', danger: true, confirmLabel: 'Delete',
        message: `Delete "${wf.name || wf.id}"?\n\nThis cannot be undone.` });
      if (!ok) return;
      const r = await gvApi.deleteWorkflow(wf.id);
      if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not deleted', 'It may not have been deleted'), detail: r.error }); return; }
      await wfvRefreshWorkflows();
    },
    exportWorkflow: (wf) => openExportModal({ id: wf.id, name: wf.name || wf.id, versionable: workflowCanHaveVersions(wf) }),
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

// Test hook: expose the pure helpers (and a couple of collaborators the tests
// reuse) without leaking them into the app's runtime contract.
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
    buildHdMemory,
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

/** The sync dialog's "This project" section: GET/PUT /api/projects/:key/sync/settings.
 *  onSaved(view) lets the opener repaint what follows the project's settings. */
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

// A signed-out Claude CLI (409 code 'claude-signed-out') gets one short red line
// whose link opens the Connect Claude Code dialog. `restore` repaints the hint's
// normal text once Check again there finds the CLI signed in (paintClaudeSetupStatus).
const claudeSignedOutHints = new Map();   // hint element -> restore()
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

/** The key a page's own Escape leaves alone: any other key, and an Escape that is somebody else's. The chat panel closes its
 *  popover with it; in the terminal it is the shell's (vim, less); beside the page (`#ask-side`) it is the chat's, and in a
 *  row's Ask for changes the field's; an open pop-up gets it through modal-guard, and the guide has its own. The pages listen
 *  in the capture phase, so this reads whether a pop-up is up BEFORE modal-guard closes it. An open menu, `defaultPrevented`
 *  and what the page itself holds open stay with each listener. */
function pageEscapeYields(e) {
  return e.key !== 'Escape' || !!chatPage.askPanel?.ownsKey(e) || !!e.target?.closest?.('.term-pane, #ask-side, .ask-changes')
    || dialogOpen(document) || !!document.querySelector('.guide-layer');
}

// A11y: Escape in the wizard view triggers #wiz-close (which navigates away; the showView leave-guard
// resets the wizard).
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || currentView() !== 'workspace-create' || pageEscapeYields(e)) return;
  // Why: Without this, Escape on an open menu also leaves the wizard, and what was typed is lost.
  if (document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;   // an open menu or picker (in <body>: the side column's Chats list too) closes first
  if (el.wizClose) el.wizClose.click();
}, true);

// Test hook: expose the wizard helpers + workspace renderers for jsdom tests.
if (typeof window !== 'undefined') {
  window.__ws = {
    setRunTarget, ensureWorkspaceOptions, loadWorkspaces, loadWorkspacesView,
    renderWorkspaces, buildWorkspaceRow, routeWsDetail, enterWizard,
    renderWizardProjects, startWizardScan, resetWizard,
    renderWorkspaceSourceBranches, importWizardPaths, renderWizardImports,
  };
}

agentsPage.wire();

// Test hook (mirrors window.__ws).
if (typeof window !== 'undefined') {
  window.__agents = { deleteAgentCard, buildAgentCard, toggleAgentDetail, openAgentEdit, agentFormRender, agentFormRead, disposeAgentForm };
}

// The two chips of a project row's team column: where each reads its status, how it draws, and where one that is
// missing goes back (metrics first).
const PROJECT_TEAM_CELLS = {
  metrics: { load: loadTmScopes, chip: renderProjectTmChip, cls: 'pl-tm', add: 'prepend' },
  policy: { load: loadTpScopes, chip: renderProjectTpChip, cls: 'pl-tp', add: 'append' },
};
// Fills the `kind` ('metrics' | 'policy') chips left by buildProjectRow, and the open project page's block and
// Overview card of the same kind. Called from renderProjectsList() (NOT loadProjectsView()):
// deleteProject and saveProjectAdd both repaint via renderProjectsList().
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

// Test hook (mirrors window.__agents).
if (typeof window !== 'undefined') {
  window.__projects = {
    loadProjectsView, renderProjectsList, buildProjectRow, deleteProject,
    confirmModal, promptModal, addProjectFlow, openProjectAddModal, saveProjectAdd, openProjectGitModal, saveProjectGit,
    openProjectBulkModal, saveProjectBulk, closeProjectBulkModal, openFolderBrowser,
    openAddProject: () => chatDeps.openAddProject(),
  };
}

newRunForm.wireStart();

/** A Schedules page change: the PATCH, the toast ('Schedule changed', or the server's reason), then the page reloads. */
async function patchSchedule(id, body) {
  try {
    await jsonFetch('PATCH', `/api/schedules/${id}`, body);
    notify({ tone: 'ok', ...splitMessage('Schedule changed') });
  } catch (err) { notify({ tone: 'err', ...splitMessage(err.message) }); }
  await schedulesView.load();
}
/** The Schedules page's series Edit: the dialog in edit mode, seeded with every stored run rule (a seed with less would
 *  PATCH defaults over them). Its Save PATCHes the rule and its run rules; a refusal stays in the dialog. */
async function editSeries(s) {
  const res = await openScheduleDialog({
    mode: 'edit', task: s.title || 'Untitled run', targetLabel: projectLabel(s),
    initial: { rule: s.rule, overlap: s.overlap, maxFailures: s.maxFailures, ifMissed: s.ifMissed, graceMin: s.graceMin, runsCount: s.runsCount },
    defaults: schedulesView.defaults,
    submit: async (r) => {
      try {
        await jsonFetch('PATCH', `/api/schedules/${s.id}`, { rule: r.repeat.rule, overlap: r.repeat.overlap, maxFailures: r.repeat.maxFailures, ifMissed: r.ifMissed, graceMin: r.graceMin });
        return { ok: true };
      } catch (err) { return { error: err.message }; }
    },
  });
  if (!res) return;
  notify({ tone: 'ok', ...splitMessage('Schedule changed') });
  await schedulesView.load();
}
/** A ticket's Change time / Change… / Reschedule: the schedule sheet, with the after-candidates of the ticket's
 *  own target (a chained ticket keeps its After side), then the PATCH. */
async function changeTicket(t) {
  const chained = !!t.after;
  const res = await openScheduleSheet({
    runTitle: t.title || '', defaults: schedulesView.defaults,
    initial: chained ? { after: t.after, afterPolicy: t.after.policy } : { scheduledFor: t.runAt, ifMissed: t.ifMissed, graceMin: t.graceMin },
    candidates: () => jsonFetch('GET', `/api/schedules/after-candidates?${t.workspaceId ? `workspaceId=${encodeURIComponent(t.workspaceId)}` : `projectDir=${encodeURIComponent(t.projectDir || '')}`}`),
  });
  if (res) await patchSchedule(t.id, res);
}
// "Is this the latest Worca?" (issue #841): GET /api/app/version paints the About badge and links
// and the sidebar marker. The server owns the cache and the 24 h interval; a failed read paints
// unknown (nothing), never an error — the check is a nicety, not a status anyone must act on.
let versionStatusSeq = 0;
// Manual update (#841): the About card's Update row, the version picker / confirm modal and the
// updating overlay (update-view.mjs). GET /api/app/update says who may update and to what.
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
  } catch { /* offline: unknown */ }
  if (mine === versionStatusSeq) paintVersionStatus(vs);
  updateUi.refresh();
  return vs;
}

// The switch saves on change, like the Theme segment: one boolean, no Save button.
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

// The sidebar marker opens Settings › General and brings the About card into view.
el.sideUpdate?.addEventListener('click', (e) => {
  e.preventDefault();
  if (location.hash !== '#settings') location.hash = '#settings';
  setTimeout(() => jumpTo(() => document.getElementById('about-card')), 0);
});
// Test hook: the shared settings with no element of their own to read on the page.
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, {
  sharedPrefs: () => ({ screensaver: lookSettings.screensaverPref, chatSummaries: chatPage.chatSummariesPref, chatLinks: chatPage.chatLinksPref, previewPorts: chatPage.previewPortGate, runEngine: mvState.runEngine }),
});

// Settings → Browser extension → Install (docs/browser-extension.md#install). The tab follows the browser Worca is
// open in until the user picks another one.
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

// Settings → Browser extension (docs/browser-extension.md).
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
// Why a pairing call failed, as one sentence, or null: `refused` before the server's words (403 extension-agent-blocked,
// 409 extension-remote-mode, 404 expired/replaced …), `lost` when no answer came.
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

// A pairing request from the extension: approve only when its code matches.
// confirmModal is ONE shared modal (modalShell): a second call while it is open overwrites its text and stacks
// listeners, so one Approve would resolve every stacked call — approving requests whose code was never shown, or
// confirming an unrelated open dialog (e.g. a delete). The pair prompt is the first confirm the SERVER opens, so
// prompts run strictly one at a time, and each waits until no other confirm is open.
const extensionPrompts = new Set();
const latestPairByOrigin = new Map();   // origin -> newest requestId: the server keeps one pending request per origin
let extensionPairQueue = Promise.resolve();
const confirmModalFree = async () => {
  while (el.confirmModal && !el.confirmModal.classList.contains('hidden')) await new Promise((res) => setTimeout(res, 250));
};
function promptExtensionPair(r) {
  if (!r || !r.requestId || extensionPrompts.has(r.requestId)) return;
  // A framed shell (the server sends frame-ancestors 'none', but an old browser may ignore it) could have a decoy
  // laid over Approve: never ask there. The request stays pending for an unframed Worca tab.
  if (window.self !== window.top) return;
  extensionPrompts.add(r.requestId);
  latestPairByOrigin.set(r.origin, r.requestId);
  extensionPairQueue = extensionPairQueue.then(async () => {
    // Waiting for a free modal stops the pair prompt from opening ON TOP of another confirm. It does not stop a
    // user-initiated confirm from opening on top of the pair prompt (e.g. deleteProject awaits a fetch, then calls
    // confirmModal). In that case one OK click resolves both. So the answer counts only when no other modalShell call
    // opened while this prompt was showing (modalGen unchanged). Otherwise the prompt asks again.
    for (;;) {
      await confirmModalFree();
      if (r.expiresAt && r.expiresAt <= Date.now()) return;   // expired while it waited in the queue
      if (latestPairByOrigin.get(r.origin) !== r.requestId) return;   // replaced by a newer request from the same extension
      if (resolvedPairRequests.has(r.requestId)) return;   // approved or denied in another Worca tab
      const pending = confirmModal({
        title: 'Connect a browser extension?',
        message: [`${r.name} (${browserLabel(r.browser)}) wants to use this Worca.\nExtension id: ${r.origin}\n\nCode: `,
          { strong: formatPairCode(r.code) },
          '\n\nApprove only if the Worca sidebar in your browser shows the same code. The extension will be able to use Chat, explain selected text on web pages and list your projects and workspaces.'],
        confirmLabel: 'Approve',
      });
      const gen = modals.modalGen;   // the Promise executor ran synchronously, so modalGen now counts THIS prompt
      openPairPrompt = r.requestId;
      openPairGen = gen;
      // modalShell focuses OK. This modal opens without a user action, so a stray Enter typed into the
      // composer must not approve: deny is the default (Esc and Enter both land on Cancel).
      el.confirmCancel.focus();
      // Close the prompt when its request ends elsewhere (another tab answered it, or the 2 min TTL ran out). Clicking
      // Cancel resolves `pending`, and the `closedElsewhere` check below then sends nothing.
      // Never click Cancel while another dialog covers the prompt (modalGen moved): that click would cancel the
      // user's own dialog. Once the cover closes, the `modalGen !== gen` path re-checks expiry and resolvedPairRequests.
      const expiry = r.expiresAt ? setTimeout(() => { if (pairPromptUncovered(r.requestId)) el.confirmCancel.click(); }, Math.max(0, r.expiresAt - Date.now())) : null;
      // A promptModal opened over this prompt and submitted with Enter hides the shared modal without resolving
      // `pending` (modalShell handles Enter only for the dialog that has fields). Seeing the modal
      // hidden under an open prompt, resolve it as Cancel; modalGen has moved, so the loop asks again.
      const watch = setInterval(() => {
        if (openPairPrompt === r.requestId && el.confirmModal.classList.contains('hidden')) el.confirmCancel.click();
      }, 250);
      const ok = await pending;
      clearTimeout(expiry);
      clearInterval(watch);
      openPairPrompt = null;
      if (modals.modalGen !== gen) continue;   // another confirm covered this one: its answer is not the person's answer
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
// `extension-pairings-changed` carries the requestId it resolved (the approve/deny routes broadcast
// `{ type:'extension-pairings-changed', requestId }`). A prompt for it that is still open in this tab closes without
// answering.
const resolvedPairRequests = new Set();
let openPairPrompt = null;
let openPairGen = 0;   // modalGen when the open pair prompt was shown
const pairPromptUncovered = (requestId) => openPairPrompt === requestId && modals.modalGen === openPairGen;
function pairRequestResolved(requestId) {
  if (!requestId) return;
  resolvedPairRequests.add(requestId);
  // Also fired for a request replaced by a newer one from the same extension.
  if (pairPromptUncovered(requestId)) el.confirmCancel.click();
}

infoTips.wire();

lookSettings.wire();

// ---------------------------------------------------------------------------
// Plugins view. Pure rendering lives in plugins-view.mjs; this block owns the
// endpoint calls, the modal shell, and ONE delegated click handler on the list.
// ---------------------------------------------------------------------------
function setPluginsMsg(text, kind, extra) {
  reportStatus(el.pluginsMsg, 'form-msg', text, kind, extra);
}

// The "user dismissed #plugin-modal" callbacks (header Close, Escape): a picker or a confirm built on the
// shell settles through them. Cleared whenever the shell closes — they belong to its content.
const pluginDismissHooks = new Set();
function onPluginModalDismiss(fn) { pluginDismissHooks.add(fn); return () => pluginDismissHooks.delete(fn); }
// `pluginModalAfterClose`: the open step's own Cancel, run once when the header Close or Escape dismisses it (set
// through mcpTab's `afterClose`); every open starts without one.
let pluginModalAfterClose = null;
// Header Close and Escape: the guardrails wizard leaves at once (Close never asks); anything else runs its
// dismiss hooks, then hides, then runs the open step's Cancel.
function dismissPluginModal() {
  if (grvState.wizard) { grvExitWizard(); return; }
  const after = pluginModalAfterClose;
  pluginModalAfterClose = null;
  for (const fn of [...pluginDismissHooks]) fn();
  closePluginModal();
  if (after) void after();
}
// Every body is a form here: a backdrop click never closes it (as before); Escape closes an untouched body
// and asks over a changed one. A body with nothing to type is never dirty, so Escape simply closes it.
const pluginGuard = el.pluginModal ? guardModal(el.pluginModal, { kind: 'form', close: () => dismissPluginModal() }) : null;

// Tiny modal shell around #plugin-modal: swap in a body element + action buttons. `guard` overrides the
// pop-up rules for this body (the wizard's own dirty test and sentence).
function pluginModal(title, bodyEl, actions = [], guard = {}) {
  pluginModalAfterClose = null;
  el.pluginModalTitle.textContent = title;
  el.pluginModalBody.replaceChildren(bodyEl);
  cardAlert(el.pluginModalActions.parentElement, null);   // a refusal an earlier dialog put in the pinned foot goes with it
  el.pluginModalActions.replaceChildren(...actions.map(([label, cls, fn]) => {
    const b = document.createElement('button');
    // Dialog actions are 32px (docs/design-system.md › Sizes): the shell drops the callers' btn-sm.
    b.type = 'button'; b.className = cls.split(' ').filter((c) => c !== 'btn-sm').join(' '); b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }));
  el.pluginModal.classList.remove('hidden');
  pluginGuard?.opened(guard);
}
/** Is `node` in the body #plugin-modal shows now? A closed modal keeps its last body, so "still in the page" is not enough. */
const pluginModalShows = (node) => !!node && !el.pluginModal.classList.contains('hidden') && el.pluginModalBody.contains(node);
/** A dialog's own Cancel where a write can be out: like the header Close, it waits while the guard is `busy`. */
const cancelPluginModal = () => pluginGuard?.cancel();
function closePluginModal() { el.pluginModal.classList.add('hidden'); pluginDismissHooks.clear(); document.dispatchEvent(new window.CustomEvent('mk-layer-closed', { detail: { layer: 'plugin-modal' } })); }

// Team metrics "Enable" dialog. Reuses the generic slot modal above; the body re-renders
// when the "Where to record" radio changes.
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
    repoInput: !!s.repoInput, needsGit: !!s.needsGit, repo: '' };   // both keys come only without git (P6)
  const holder = document.createElement('div');
  const errEl = document.createElement('small'); errEl.className = 'hint err tm-enable-err'; errEl.hidden = true;
  const showTmEnableErr = (msg) => { errEl.textContent = msg; errEl.hidden = !msg; };
  const paint = () => holder.replaceChildren(renderEnableDialogBody(view, { doc: document }), errEl);
  paint();
  holder.addEventListener('input', (e) => { if (e.target.classList.contains('tm-repo')) view.repo = e.target.value; });   // kept across repaints
  holder.addEventListener('change', (e) => {
    if (e.target.name === 'tm-where') {
      view.mode = e.target.value;
      paint();
      // The body re-renders: keep keyboard focus on the radio the user is arrowing through.
      holder.querySelector(`input[name="tm-where"][value="${view.mode}"]`)?.focus();
    }
    if (e.target.name === 'tm-attribution') view.attribution = e.target.value;
  });
  let submitting = false;
  const submit = async () => {
    if (submitting) return false;                         // enable pushes to origin: never twice
    submitting = true;
    const btnEl = document.querySelector('#plugin-modal .tm-enable-submit');
    if (btnEl) btnEl.disabled = true;
    const done = (v) => { submitting = false; if (btnEl) btnEl.disabled = false; return v; };
    const target = holder.querySelector('select.tm-delegate-target');
    // With no candidates the select renders empty and `target.value` is ''. POSTing
    // { mode:'delegate', delegateTo:'' } round-trips to a 400 that reads like a server fault;
    // refuse locally and say why instead.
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
      if (r.status === 409 && j?.code === 'GIT_MISSING') { errEl.replaceChildren(renderNeedsGit(document)); return done(false); }   // a typed repository off GitHub, no git here
      errEl.textContent = [j?.error, j?.stderr && j.stderr.trim(), j?.hint].filter(Boolean).join(' · ');
      return done(false);                                 // keep the modal open
    }
    closePluginModal();
    await Promise.all([paintProjectCells('metrics', true), onDone ? onDone(j) : null]);
    return done(true);
  };
  // The submit is not a withButton(), so the shell's default busy() cannot see it: while the POST is out,
  // Escape, the header Close and Cancel wait for its answer (it lands in this dialog).
  pluginModal('Set up team metrics', holder, [
    ['Cancel', 'btn btn-sm', cancelPluginModal],
    ['Create and enable', 'btn btn-primary btn-sm tm-enable-submit', submit],
  ], { busy: () => submitting });
  if (view.needsGit) document.querySelector('#plugin-modal .tm-enable-submit').disabled = true;
}

// A source off GitHub on a machine without git (P6): the action's own dialog says `Needs git` (header Close only).
const isGitMissing = (r) => !!(r && !r.ok && r.status === 409 && r.data && r.data.code === 'GIT_MISSING');
function needsGitModal(title) { pluginModal(title, renderNeedsGit(document)); }

// The Marketplace page (ui/public/marketplace/, CONTRACT §3.5). `pluginsViewMarketplaces` stays the snapshot the consent
// dialog's needs-git lookup, Team policy installs (marketplaceEntryFor), ensureMarketplacesLoaded and the policy editor read.
let pluginsViewMarketplaces = [];
let marketplacePage = null;   // SM15: P5–P7 read it (e.g. the marketplace-add-changed forward)
marketplacePage = mountMarketplace({ doc: document, win: window, deps: {
  api: pluginApi, notify, confirmModal, promptModal, openMenu, invalidateAgentCaches, openSetupChecklist, setMsg: setPluginsMsg,
  loadPolicy: () => loadTpScopes({ force: true }),   // SM35: state.policy (P5's Team policy card)
  navigate: (hash) => { const t = String(hash).replace(/^#/, ''); if (location.hash.slice(1) !== t) location.hash = t; },
} });
// A trusted home's installs re-run when the synced marketplaces change under the open page (a card refresh, Retry,
// Refresh all, a finished Add, another tab): a required plugin may be listed now. Never on every read — a failing
// install would repeat on each background re-read.
let marketplaceSyncSig = null;
const marketplacesSyncSig = (ms) => (ms || []).filter((m) => m && m.lastSync).map((m) => `${m.id}@${m.lastSync.sha}`).sort().join('|');
marketplacePage.onChange((s) => {
  setTopnavPlugins(s.plugins, s.marketplaces);    // the search lists what the page just read
  pluginsViewMarketplaces = s.marketplaces;
  const sig = marketplacesSyncSig(s.marketplaces);
  const prev = marketplaceSyncSig;
  marketplaceSyncSig = sig;
  // Why: On every read, a trusted home's failing install would run again at each background refresh.
  if (prev !== null && sig !== prev && currentView() === 'marketplace') void paintPluginsPolicy(false);
});
// Every caller (Team policy, the action flows) reloads the page here; only a route entry passes refresh.
async function loadPluginsView({ refresh = false } = {}) {
  await marketplacePage.load({ refresh });
  paintPluginsPolicy(false);                     // team policy (design board 10): a trusted home's installs, from the scopes load() just read
}
// One entry, one load (CONTRACT §4): a tab hop inside the page only selects the tab. A top bar search pick
// (#marketplace/installed/<name>[/settings], #marketplace/browse/<marketplace>/<name>) also opens that plugin's sheet.
function enterMarketplace(param, prevView) {
  marketplacePage.setTab(tabFromParam(param));
  const loading = prevView !== 'marketplace' ? loadPluginsView({ refresh: true }) : null;
  const target = targetFromParam(param);
  if (target) void openMarketplaceTarget(target, loading);
}
// The sheet needs the page's lists: wait for the entry's own read (never a second one) when nothing is loaded yet.
async function openMarketplaceTarget(target, loading) {
  const hash = location.hash;
  try {
    if (!marketplacePage.state.loaded) await (loading || marketplacePage.load());
  } catch { return; }
  if (location.hash !== hash || !marketplacePage.state.loaded) return;   // moved on, or the read failed (its own message shows)
  if (target.kind === 'manage') marketplacePage.act('openManage', target.name, target.section ? { section: target.section } : {});
  else marketplacePage.act('openPlugin', { name: target.name, marketplace: target.marketplace });
}

// #555 D5: the consent dialog closes before the request, so its result is a keyed toast that
// replaces the progress one — visible from Team policy as well as the Plugins page.
// `onInstalled` lets the caller repaint its own page (Team policy) after a success.
function openInstallConsent(entry, { onInstalled = null } = {}) {
  const err = Object.assign(document.createElement('small'), { className: 'hint err', hidden: true });
  const body = document.createElement('div');
  // A marketplace off GitHub on a machine without git: the source line says Needs git and only Cancel is offered.
  const needsGit = !!pluginsViewMarketplaces.find((m) => m.id === entry.marketplace)?.needsGit;
  body.append(renderInstallConsent(entry, entry.inventory || {}, { needsGit }), err);
  if (needsGit) return void pluginModal(`Will install: ${entry.name}`, body, [['Cancel', 'btn btn-sm', closePluginModal]]);
  pluginModal(`Will install: ${entry.name}`, body, [
    ['Cancel', 'btn btn-sm', closePluginModal],
    ['Install', 'btn btn-primary btn-sm', async (ev) => {
      if (ev && ev.detail > 1) return;   // a double click's second click: the first one is already asking
      const req = { repoUrl: entry.repoUrl, subdir: entry.subdir, name: entry.name, sha: entry.sha,
        ...(entry.marketplace ? { marketplace: entry.marketplace } : {}) };
      // No git here: the server decides (a later transport may install without git); its GIT_MISSING stays in this dialog (U17).
      const btn = ev && ev.currentTarget; if (btn && !gitOn()) btn.disabled = true;
      const pre = gitOn() ? null : await pluginApi('POST', '/api/plugins/install', req);
      if (pre && !pre.ok && pre.data && pre.data.code === 'GIT_MISSING') { err.textContent = pre.data.error || GIT_MISSING_TEXT; err.hidden = false; if (btn) btn.disabled = false; return; }
      // Why: Without the check, an install that answers late closes another dialog and what is typed there is lost.
      if (pluginModalShows(body)) closePluginModal();   // closed meanwhile: another dialog may show in the shell by now
      const key = `plugin-install-${entry.name}`;
      notify({ tone: 'info', title: `Installing ${entry.name}…`, key, timeout: 0 });
      const { ok, data } = pre || await pluginApi('POST', '/api/plugins/install', req);
      if (!ok) {
        // A cached snapshot can point at a sha the remote no longer has (force-push,
        // rebase): git's raw complaint is unreadable, so map it to the real fix (C3).
        if (/not a valid object name|does not exist/.test(data.error || '')) {
          return setPluginsMsg('This plugin snapshot is stale. Refresh the marketplace and try again.', 'err', { key });
        }
        return setPluginsMsg(data.error || 'install failed', 'err', { key });
      }
      setPluginsMsg(`Installed ${entry.name}.`, 'ok', { key, action: { label: 'Open', run: () => openPluginSettings(entry.name) } });
      invalidateAgentCaches();                 // plugin agents join the registry
      loadPluginsView();
      onInstalled?.();
    }],
  ]);
}

// One PUT per source form, each with ITS OWN sourceId — merging every form
// into a single sourceId-less PUT would 400 for multi-source plugins (the
// server only infers sourceId when the plugin has exactly one source).
// Stops at the first refusal, and once the dialog is closed: the forms not written yet stay as they were. A closed
// dialog has no error line either, so what became of the save is then a toast and the caller has nothing left to say.
async function savePluginConfigForms(name, body) {
  const forms = [...body.querySelectorAll('.pl-config-form')];
  let written = 0;
  let refused = null;
  for (const f of forms) {
    if (!pluginModalShows(body)) break;
    // `profile` is absent for a single-profile source, so this PUT is identical
    // to the pre-profiles one there. Channel forms carry channelId instead of
    // sourceId; the model-secrets form routes through { target: 'modelSecrets' }.
    const collected = collectConfigForm(f); // { sourceId | channelId, values } (+ profile)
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

// Creating a profile is its own call: the roster entry has to exist before the
// config form has anything to write into. Reopens on the NEW profile, which is
// what the user wants to fill in next. A rejected id re-asks with what was typed
// and the server's reason, so the user corrects it in place — the Settings modal
// underneath stays as it was.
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
  loadTaskSources();               // the New Pipeline profile bar lists this roster
  await openPluginSettings(name, answers.id);
}

// showErr: the Settings modal's error line — a failure is reported where the
// user is looking, not on the Plugins page behind the modal.
async function deletePluginProfile(name, sourceId, profile, showErr) {
  if (!profile) return;
  // The server also drops every project binding that named it, so this is not
  // just a settings delete — say so before it happens, not after.
  const ok = await confirmModal({
    title: 'Delete profile', danger: true, confirmLabel: 'Delete',
    message: `Delete profile "${profile}"?\n\nIts settings, token and any project bound to it are removed.`,
  });
  if (!ok) return;
  const url = `/api/plugins/${encodeURIComponent(name)}/profiles/${encodeURIComponent(profile)}?sourceId=${encodeURIComponent(sourceId)}`;
  const r = await pluginApi('DELETE', url);
  if (!r.ok) return showErr(r.data.error || 'could not delete the profile');
  // Deleting also drops the bindings that named it, so the pane may fall back
  // to the gate — refresh it rather than leaving a profile that no longer exists.
  loadTaskSources();
  await openPluginSettings(name);
}

// Connect: save the form, then poll validateConfig until it settles. Polling
// is what lets an interactive sign-in (a browser the connector launched, which
// outlives the op time limit) finish without the user clicking again — the
// connector answers { pending: true } for as long as it is still waiting.
const CONNECT_POLL_MS = 5000;
const CONNECT_MAX_MS = 5 * 60 * 1000;

async function connectPluginSource(name, sourceId, slot, profile) {
  // A second Connect click starts a NEW loop over the same slot; the run id
  // makes the old one stand down instead of the two fighting over what the
  // slot shows (each has already re-launched validateConfig).
  const run = (Number(slot.dataset.connectRun) || 0) + 1;
  slot.dataset.connectRun = String(run);
  const owns = () => pluginModalShows(slot) && slot.dataset.connectRun === String(run);
  const started = Date.now();
  for (;;) {
    // The modal can be dismissed mid-poll (or the loop superseded by a newer
    // Connect); stop rather than render into a detached or stolen node.
    if (!owns()) return;
    const { ok, data } = await pluginApi('POST', '/api/sources/call', { plugin: name, sourceId, op: 'validateConfig', profile }, { asks: true });
    if (!owns()) return; // superseded while the call was in flight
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

// profile: which configuration of a multiProfile source to echo. Absent = the
// server's pick (the first in the roster), which is what opening from the list does.
// seeds: the team policy's non-secret values for this plugin (docs/team-policy.md "Plugins"),
// filled into fields that are still blank — never over a stored value, never a secret — and
// saved only when the user saves.
async function openPluginSettings(name, profile, { seeds = null } = {}) {
  const typed = typedSince(document);
  const { ok, data } = await saves.read(`plugin ${name}`, () => pluginApi('GET', `/api/plugins/${encodeURIComponent(name)}/config${profile ? `?profile=${encodeURIComponent(profile)}` : ''}`));
  if (!ok) return setPluginsMsg(data.error || 'config load failed', 'err');
  if (typed()) return;
  // Multi-source { sources:[{id,schema,values}] }, single-source { schema, values } tolerated.
  const sources = Array.isArray(data.sources) ? data.sources
    : [{ id: data.sourceId || '', schema: data.schema || [], values: data.values || {} }];
  const body = renderConfigForm({ sources, channels: data.channels || [] });
  if (seeds && typeof seeds === 'object') {
    const filled = [];
    for (const input of body.querySelectorAll('.pl-config-form input[data-key], .pl-config-form select[data-key]')) {
      const key = input.dataset.key;
      // Why: A stored secret reads as empty here: without this check a policy value would replace it on Save.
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
  // Model secrets (design §9.7): one extra form, marked with data-target so the
  // save loop routes it through the { target: 'modelSecrets' } write.
  if (data.models && Array.isArray(data.models.schema) && data.models.schema.length) {
    const head = document.createElement('h4');
    head.className = 'pl-config-h';
    head.textContent = 'Model secrets';
    body.appendChild(head);
    // Credential broker on: each person adds these keys on the key page. A value saved
    // here before keeps its form, only so it can be cleared.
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
  // Roster controls (multiProfile sources only — absent otherwise). Switching
  // profile REOPENS the pane: the values are the server's per-profile echo, so
  // there is nothing sensible to show until it has answered for the new one.
  // Reopening discards typed-but-unsaved edits, so a dirty form asks first —
  // and puts the select back when the answer is no.
  const sourceById = (id) => sources.find((s) => (s.id || '') === id) || {};
  let edits = 0;
  let kept = 0;       // how many of them the last Save or Connect wrote
  let late = false;   // one was made while those writes were out: not saved, whatever it reads now
  body.querySelectorAll('.pl-config-form').forEach((f) => {
    f.addEventListener('input', () => { edits += 1; });
  });
  body.querySelectorAll('.pl-profile-sel').forEach((sel) => {
    const prev = sel.value;
    sel.addEventListener('change', async () => {
      // The select has ALREADY moved by the time a non-blocking dialog opens, so
      // snap it back first and only re-apply the choice once the answer is yes.
      const wanted = sel.value;
      if (edits !== kept) {
        // Why: If the person says no, a list left on the new profile makes Save write into a profile it does not show.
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
  // Adding or removing a profile opens this pane again on the answer, so nothing closes it before that.
  const { busy, run } = oneWrite();
  body.querySelectorAll('.pl-profile-add').forEach((btn) => {
    btn.addEventListener('click', run(() => addPluginProfile(name, btn.dataset.sourceId)));
  });
  // A failed Save / profile removal lands here, next to the actions, and the
  // modal stays open so the offending value can be fixed without reopening it.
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
  // A multi-profile source with an empty roster has nothing to connect WITH.
  const connectable = sources.filter((s) => !s.multiProfile || s.profile);
  // Save and Connect write one form after another: closing the dialog stops them, so Escape is Cancel while they are out.
  // Connect's wait for a sign-in writes nothing: an edit made then is asked about. A second press meanwhile does nothing.
  let out = false;
  // What was saved is no unsaved edit any more.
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
    // Connect only exists for task sources (validateConfig is a task-source
    // op): a channels-only chat plugin would get a button whose every outcome
    // misleads — "Add a profile first." for a plugin that CANNOT have
    // profiles — so it gets no button at all.
    ...(sources.length ? [['Connect', 'btn btn-sm', async () => {
      if (out) return;
      if (!connectable.length) {
        return slot.replaceChildren(renderConnectResult({ ok: false, errors: [{ message: 'Add a profile first.' }] }));
      }
      const { saved, error, closed } = await saveForms();
      if (closed) return;
      if (!saved) return slot.replaceChildren(renderConnectResult({ ok: false, errors: [{ message: error }] }));
      // One result block PER SOURCE, kept side by side: a later source's
      // success must never paint over an earlier source's failure.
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
      // Sequential so two sources never race the same browser launch.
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

// ---- Guardrails view (named sets: list + two-step wizard popup) ----
// All view state lives here; loadGuardrailsView rebuilds the list, and the wizard
// (Step 1 start-picker -> Step 2 editor) renders into the #plugin-modal body.
const grvState = { sets: [], editing: null, saved: null, wizard: null };
// The wizard's dirty test (Step 1 has no editor: never dirty) and sentence, for the pop-up rules.
const grvWizardDirty = () => { const root = el.pluginModalBody.querySelector('.grv-editor'); return !!root && grvDirty(root); };
const GRV_GUARD = { isDirty: grvWizardDirty, discardMessage: 'This guardrail set has unsaved changes.', busy: () => !!grvState.wizard?.saving };
const grvClone = (o) => JSON.parse(JSON.stringify(o));
const emptyGuardrails = () => ({ honorProjectSettings: true, envScrub: false, envAllowlist: [], protectedPaths: [], deny: [] });

function setGuardrailsMsg(text, kind) {
  reportStatus(el.guardrailsMsg, 'form-msg', text, kind);
}

const GRV_LIST_FIELDS = { 'gr-allow': 'envAllowlist', 'gr-paths': 'protectedPaths', 'gr-deny': 'deny' };

// Re-render the Step-2 editor into the modal body (was an inline #guardrails-list swap).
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

// Open the wizard. mode 'create' starts at Step 1; 'edit'/'view' open Step 2 for `set`.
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
// Close the wizard + refresh the list. Normalizes a deep-link hash back to the bare
// Guardrails tab (router reloads); a bare hash refreshes in place.
function grvExitWizard() {
  grvDropWizard();
  if (location.hash.slice(1).startsWith('settings/guardrails/')) location.hash = 'settings/guardrails';
  else loadGuardrailsView();
}

function grvDirty(rootEl) {
  return JSON.stringify(collectGuardrailEditor(rootEl)) !== JSON.stringify(grvState.saved);
}

// collect -> mutate -> full re-render of the Step-2 editor.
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
    // "Save as new set": flip the read-only built-in view into a create, prefilled.
    grvState.wizard = { mode: 'create', step: 2, sourceId: grvState.editing.id };
    const settings = cur.settings;
    grvState.editing = { id: null, name: '', origin: null };
    grvState.saved = { name: '', settings: grvClone(settings) };
    el.pluginModalTitle.textContent = 'Create guardrails'; // header was 'View guardrail set'
    grvRenderEditor(settings, { dirty: false, msg: '', msgErr: false });
    el.pluginModalBody.querySelector('.grv-name-input')?.focus();
    return;
  }
  if (!cur.name) return grvRenderEditor(cur.settings, { dirty: true, msg: 'name is required', msgErr: true });
  grvState.editing.name = cur.name;
  const isCreate = mode === 'create';
  const url = isCreate ? '/api/guardrails' : `/api/guardrails/${encodeURIComponent(grvState.editing.id)}`;
  const { wizard } = grvState;
  wizard.saving = rootEl.inert = true;   // until the answer the wizard takes no key, no press and no way out
  try {
    const res = await saves.save('guardrails', () => fetch(url, {
      method: isCreate ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cur.name, settings: cur.settings }),
    }));
    const data = await safeJson(res);
    const msg = res.ok ? '' : (data.errors ? data.errors.join('; ') : data.error) || `HTTP ${res.status}`;
    // Left by the address bar while the request was in flight: a toast says how it ended.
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

// Settings › Labs (docs/feature-flags.md): one controller, made on first entry; a chip's
// '#settings/experimental/<key>' lands on that flag's row.
let flagsTabCtl = null;
function loadFlagsTab(sub = '') {
  if (!el.flagsHost) return;
  if (!flagsTabCtl) {
    flagsTabCtl = createFlagsView({ host: el.flagsHost, msgEl: el.flagsMsg, resetBtn: el.flagsReset,
      api: (method, body) => mcpApi(method, '/api/flags', body), confirm: confirmModal });
  }
  void flagsTabCtl.load(sub ? safeDecode(sub) : '');
}

// ── Scripts page (scripts-workbench-design.md §5) ───────────────────────────
// One controller per visit (C2): scripts-view.mjs owns the pixels, this owns the
// endpoint calls and the lifetime. state.scriptsList is the ONE cached copy of
// the registry list; a scripts-changed frame drops it.
let scriptsCtl = null;

function scriptsCall(method, url, body) { return viewApi(method, url, body); }
const scriptUrl = (key, tail = '') => `/api/scripts/${encodeURIComponent(key)}${tail}`;

const histActionEntries = new WeakMap();    // .hist-card -> its history entry (p.checkout), for in-place badge repaints

// ---- running actions: sidebar card, header pill, tab dots, History badges ----
/** Called after every refresh of state.actionsRunning: the tool panel's Browser tabs and its + page (issue 1064). */
const runningActionsListeners = new Set();
const runPrListeners = new Set();   // run-pr-changed: a run's PR was recorded or changed state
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
  if (s.histKey == null) return;   // the run row was archived meanwhile: nowhere to go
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
    // The column's rows and the rail flyout's copy (its buttons are menu items). A repaint under a
    // focused row (a Stop just pressed, in the column or in the open flyout) keeps focus in that list:
    // the same control of the same row while its service still runs, else the same control of the
    // first row. With no service left, focus goes to the open page's row — never to <body>.
    const colHost = document.getElementById('side-actions-rows');
    const flyHost = document.getElementById('side-actions-fly-rows');
    const focusHost = [colHost, flyHost].find((host) => host && host.contains(document.activeElement)) || null;
    const focused = focusHost ? document.activeElement : null;
    const focusedId = focused?.closest('.act-srow')?.dataset.instanceId;
    const focusedPart = focused?.classList.contains('act-stop') ? '.act-stop'
      : focused?.classList.contains('act-srow-open') ? '.act-srow-open' : '.act-srow-name';
    const tileFocused = !!sideActionsTile && document.activeElement === sideActionsTile;   // the rail tile goes with the last row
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
    else if (sideActionsFlyout?.isOpen()) sideActionsFlyout.reposition();   // the card grew or shrank beside its tile
    if ((focused && !focused.isConnected) || (tileFocused && !rows)) {
      const host = rows && (focusHost === colHost || sideActionsFlyout?.isOpen()) ? focusHost : null;
      const row = host && [...host.querySelectorAll('.act-srow')].find((r) => r.dataset.instanceId === focusedId);
      // The same control of the same row, else that row's Stop (its name is plain text once its run loses its
      // saved row; never its globe, issue 1064), else the same control of the first row.
      const next = host && (row?.querySelector(`button${focusedPart}`) || row?.querySelector('button.act-stop')
        || host.querySelector(`button${focusedPart}`) || host.querySelector('button'));
      // Else the open page's row, or the first control that takes focus here: a control that is
      // not shown ignores focus() (the collapse toggle on a tablet or a phone); Activity in the top bar shows at every
      // level and every width.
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

// ---- Create PR "Try it first": the footer button, then the strip once checked out ----
// Follows loadShipItRemotes: every await re-checks the generation, and nothing here ever
// blocks .shipit-ok.
async function paintShipItTry(modal, record, gen, isClosed) {
  const box = modal.querySelector('.shipit-try');
  const tryBtn = modal.querySelector('.shipit-try-btn');
  if (!box || !tryBtn) return;
  box.hidden = true; box.replaceChildren();
  tryBtn.hidden = true; tryBtn.onclick = null;
  let tryFocused = false;   // set on click: a disabled button can drop focus, so read it before disabling
  let checkingOut = false;  // an actions-changed repaint while the POST is out must not re-enable the button
  // Focus never falls to <body>: back on Try it first when it is still shown, else on Create PR.
  const settleTryFocus = () => {
    if (!tryFocused) return;
    tryFocused = false;
    (tryBtn.hidden ? modal.querySelector('.shipit-ok') : tryBtn).focus();
  };
  const scope = runScopeQuery(record);
  const call = (method, tail, body) => viewApi(method, actionsRunUrl(record.id, tail, scope), body);
  const repaint = async () => {
    if (gen !== shipIt.shipItRemotesGen || isClosed()) return;   // a closed dialog stops following actions-changed
    // Why: After this wait the dialog can belong to another run: its button would then check out the wrong run.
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
    // A failed checkout says so on the card; repaint() re-enables (or hides) the button either way.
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
  box.__repaint = repaint;                       // refreshActionsStrips() calls it on actions-changed
  await repaint();
}

// ---- project / workspace Actions tabs ----
function actionsTabError(sec, text) {
  const p = document.createElement('p'); p.className = 'hint err'; p.textContent = text;
  sec.replaceChildren(p);
}
// #555: the editor's Save reports on the button; a field the server names gets the error,
// anything else is a card alert above Save; success also raises a toast naming the project.
function actionsEditorSave(sec, url, okTitle) {
  let dirty = null;
  const save = async (body, button) => {
    const editor = sec.querySelector('.actions-config');
    dirty ||= trackDirty(editor, { saveBtn: button });
    clearFieldErrors(editor);
    cardAlert(editor, null);
    // The tracker owns the idle state (withButton reads button._fbIsClean), so no idleDisabled.
    const s = await withButton(button, () => viewApi('PUT', url, body));
    if (s.skipped) return;
    if (s.ok) { dirty.markClean(); notify({ tone: 'ok', title: okTitle }); return; }
    const text = sentenceCase(s.data?.error || `The server answered ${s.status}.`);
    const target = editorFieldEl(editor, s.data?.field);
    if (target) fieldError(target, text);
    else cardAlert(editor, { title: failedTitle(s.status), detail: text });
  };
  // Track from first paint so Save starts disabled. The editor is built once per tab
  // (dataset.loaded) and not re-rendered on save, and this microtask runs after
  // sec.replaceChildren, so the tracker is never bound to stale DOM.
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
  // The full text of ONE output. A Run all keeps a result per case, so the link
  // must name which one; a single run omits it.
  benchOutput: (benchId, port, caseId = null) => `/api/scripts/bench/${encodeURIComponent(benchId)}/output/${encodeURIComponent(port)}`
    + (caseId ? `?caseId=${encodeURIComponent(caseId)}` : ''),
  history: () => scriptsCall('GET', '/api/history'),
  runArtifacts: (runId) => scriptsCall('GET', `/api/runs/${encodeURIComponent(runId)}/artifacts`),
  runArtifact: (runId, rel) => scriptsCall('GET', `/api/runs/${encodeURIComponent(runId)}/artifact?rel=${encodeURIComponent(rel)}`),
  projects: () => scriptsCall('GET', '/api/projects'),
};

// The editor's highlighter (C11): the vendored hljs loader when the grammar is
// there, escaped text otherwise. The editor itself never touches raw source.
async function scriptHighlight(text, language) {
  try {
    const bound = await diffHljsLoader.forLanguage(language);
    if (bound) return bound.highlight(String(text ?? ''), language);
  } catch { /* a missing grammar degrades to plain rows, never to raw markup */ }
  // Why: The editor writes this as innerHTML: unescaped, a script's own text would run as markup.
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
      // The controller speaks Scripts-page addresses ('scripts', 'scripts/<key>', 'scripts/new/<rt>');
      // the page lives in the Workflows view's sheet now (D6), so they are re-rooted there.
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
        // A picker must settle when the shell itself is dismissed (header Close, Escape): its dismiss hooks.
        onClose: (fn) => onPluginModalDismiss(fn),
      },
      ws: { send: (obj) => { const sock = state.ws; if (sock && state.wsReady) { try { sock.send(JSON.stringify(obj)); } catch { /* ignore */ } } } },
      doc: document,
    });
  }
  void (draft ? scriptsCtl.openDraft(draft) : scriptsCtl.route(param));
}

/** The chat's script card → Edit…: the script wizard at Build & test with the draft. The address names the
 *  runtime (`new/<rt>`, what the controller itself shows), so the wizard's step-1 pill (`scripts/new`) is a real
 *  hash change that works. */
async function openScriptDraft(draft) {
  const rt = ['node', 'python', 'shell'].includes(draft && draft.meta && draft.meta.runtime) ? draft.meta.runtime : 'node';
  const to = `workflows/scripts/new/${rt}`;
  wfvPendingDraft.script = draft;
  if (location.hash.slice(1) === to) { if (scriptsCtl) { wfvPendingDraft.script = null; await scriptsCtl.openDraft(draft); } else await routeWorkflows(`scripts/new/${rt}`); }
  else location.hash = to;
}

if (typeof window !== 'undefined') window.__scripts = { mountScriptsView, scriptsApi, ctl: () => scriptsCtl };

// Final routing: render the list and, when `param` names a set, open the wizard in
// 'edit' (user) or 'view' (built-in). Resets a stale wizard on any path that does not
// open a fresh one (browser Back to the bare list, or a bad deep-link).
async function loadGuardrailsView(param = '') {
  if (!el.guardrailsList) return;
  setGuardrailsMsg('');
  if (grvState.wizard?.saving) grvDropWizard();   // left by the address bar: a toast says how its save ended
  const { wizard } = grvState;   // one opened while the list is read stays: it may hold typed text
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
    if (wizard && grvState.wizard === wizard) grvDropWizard();   // a stale one (browser Back / bad id)
  } catch (e) {
    setGuardrailsMsg(e.message, 'err-inline');
  }
}

modelsPage.wire();

// ---------------------------------------------------------------------------
// Statistics view
// ---------------------------------------------------------------------------
// A remembered view chip (#718 slice 4), per browser. A missing or throwing localStorage, or a stale value,
// falls back, so module evaluation never breaks on it.
const VIEW_CHIPS = ['overview', 'person', 'cost'];
const STATS_VIEW_KEY = 'worca-cc.stats.view';
function storedChoice(key, allowed, fallback) {
  try { const v = localStorage.getItem(key); return allowed.includes(v) ? v : fallback; } catch { return fallback; }
}
// Why: setItem throws when browser storage is full, and then a press on a view chip would load nothing.
function storeChoice(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

// 'tag' was the By cost tag chip (#718 slice 4); the Cost and value report replaced it (labels-cost-tags s3).
const storedStatsView = () => { const v = storedChoice(STATS_VIEW_KEY, [...VIEW_CHIPS, 'tag'], 'overview'); return v === 'tag' ? 'cost' : v; };
const statsState = { range: null, from: '', to: '', tags: [], person: '', groupBy: '', view: storedStatsView(), last: null };

let costReport = null;   // one instance for the page: a refetch repaints the same chart, so its areas morph
function costReportFor() {
  if (costReport) return costReport;
  let reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* no matchMedia */ }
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

// document.createElement, not `new Option`: the jsdom test harness exposes only `document`.
const statsOption = (text, value) => Object.assign(document.createElement('option'), { textContent: text, value });

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Highlight the chosen #stats-view chip → the view to show and the dims (policy dimensions, in their
 *  order) the Cost report's picker leads with. Every chip shows: the Cost report's built-in dimensions always exist. */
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
  // seg highlight
  for (const b of el.statsRange.querySelectorAll('button')) {
    b.classList.toggle('on', b.dataset.range === statsState.range);
  }
  // Custom: show the dates; an inverted pair is refused here, so no request is sent for it.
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
  if (body.childElementCount) body.classList.add('is-loading');   // before any await: painted synchronously
  const { view, dims } = await paintStatsViewChips().catch(() => ({ view: 'overview', dims: [] }));
  // Cost has its own filter bar (cost-report.mjs), so the page's cost tag field and Person select step aside.
  const cost = view === 'cost';
  document.getElementById('stats-tags').hidden = cost;
  document.getElementById('stats-person').closest('.select-wrap').hidden = cost;
  // A network-level rejection is not an !res.ok — without this catch it escapes
  // as an unhandled rejection and leaves the body stuck in .is-loading.
  let res, data;
  try {
    // The chip decides groupBy, and Cost asks for the per-run facts (its own chips filter them in the browser).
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
  statsState.last = data;                               // the export reads the rows on screen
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

// List surface: open the wizard (deep-link via hash) or delete. Editor events now
// live on the modal body (the editor renders inside #plugin-modal).
if (el.guardrailsList) {
  el.guardrailsList.addEventListener('click', (e) => {
    const t = e.target;
    const edit = t.closest && t.closest('.grv-edit');
    if (edit) { location.hash = `settings/guardrails/${edit.dataset.id}`; return; }
    const del = t.closest && t.closest('.grv-delete');
    if (del) { deleteGuardrailSetFlow(del.dataset.id); return; }
  });
}

// Wizard surface: Step-1 (source/next/cancel) + Step-2 editor events. Gated on an
// open wizard so other #plugin-modal consumers are untouched.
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
      // Returning via Back and re-picking the SAME source restores the in-progress
      // Step-2 edits instead of silently re-seeding (no data loss on Back -> Next).
      const restore = w.work && srcId === w.sourceId;
      const settings = restore ? w.work.settings : seed;
      const name = restore ? w.work.name : '';
      grvState.wizard = { mode: 'create', step: 2, sourceId: srcId }; // drops w.work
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
      grvState.wizard.work = editorEl ? collectGuardrailEditor(editorEl) : null; // stash edits for same-source return
      grvState.wizard.step = 1;
      grvRenderStep1();
      return;
    }
    const root = t.closest('.grv-editor');
    if (!root) return;
    const sw = t.closest('.switch');
    if (sw && !sw.classList.contains('disabled')) {
      const fld = sw.classList.contains('gr-honor') ? 'honorProjectSettings' : 'envScrub';
      return grvMutate(root, (s) => { s[fld] = !s[fld]; });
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
      const fld = e.target.classList.contains('gr-honor') ? 'honorProjectSettings' : 'envScrub';
      return grvMutate(root, (s) => { s[fld] = !s[fld]; });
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

// Resume splits (the run page's bar and the saved run's): a click outside any split closes every
// open resume menu. One listener covers every location; the caret/item clicks already
// stopPropagation, so the parity with #start-split's click-away holds (closeStartMenu).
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

// Statistics: range segmented control + chart tooltip. Both are delegated, so
// they survive every replaceChildren() the loader does on #stats-body.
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
// Chart tooltip: pointerover/focusin on a .ch-hit fills and shows the section's own
// tip element; pointerout/focusout hides it. Shared by Stats (#stats-tip) and Team
// metrics (#tm-tip) — behaviour must stay byte-for-byte equivalent for both.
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

/** The distinct people who started loaded runs: [{ key, name, label, count }], the viewer first. */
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

// Repaint the pills and the Runs list from the in-memory dataset (no refetch).
function paintHistory() {
  // The View menu's "Started by" (D6): a person no longer among the loaded runs falls back to Everyone.
  if (runsUi.view.person && !historyPeople().some((pp) => pp.key === runsUi.view.person)) runsUi.view = { ...runsUi.view, person: '' };
  if (inRunsView()) paintRunsList();
  updateNavCounts();       // a paused History row counts toward the badge
  refreshHdFromRow();      // an open saved run re-reads its row
  refreshProjOverview();   // the Projects page reads historyAll too
  rdHandOffOpen();         // a finished run on the Running page moves to its saved row
  scheduleGroupPagePaint(); // a feature / group page opened by a deep link reads its members' rows from here (QA)
  for (const h of memoryHosts) patchRunRefs(h, memoryRunInfo);   // Settings › Memory names its runs in place (D5)
}
// One coalescer is enough now: there is at most one project page open. It reads the controller
// at FIRE time, so a page swapped inside the window refetches the new scope — a harmless reload.
const pokeProjectMemory = coalesce(() => {
  const ctl = projectPage.projDetail && projectPage.projDetail.memCtl;
  if (ctl) void ctl.load(ctl.selectedName(), { fromFrame: true });
}, COMMENT_POKE_MS);
const pokeProjectTeam = coalesce(() => {
  const ctl = projectPage.projDetail && projectPage.projDetail.teamCtl;
  if (ctl && projectPage.projDetail.memView === 'team') void ctl.load();
}, COMMENT_POKE_MS);

costPopover.wire();

// Escape on the History detail screen navigates back to the list.
document.addEventListener('keydown', (e) => {
  if (pageEscapeYields(e)) return;
  if (currentView() !== 'history') return;
  if (!el.histShell || !el.histShell.classList.contains('detail-open')) return;
  if (runsListOwnsEscape()) return;   // the Runs list's selection or menu owns Escape (D21)
  if (e.target?.closest?.('.wf-log-drawer')) return;                 // the step log drawer owns its Escape (closes itself)
  // An open diff-comment composer owns Escape: it cancels the draft (the textarea's
  // own keydown does that) instead of sending the whole detail screen back to the
  // list. Same shape as the modal guards above — this listener is CAPTURE phase, so
  // a guard here is the only way to opt a subtree out.
  if (e.target && typeof e.target.closest === 'function' && e.target.closest('.hd-cmt-composer')) return;
  if (closeCostPop({ focusTrigger: true })) return;
  // The run page steps back to the list, in the slide only: side by side the list is already there.
  if (runsLayout() === 'slide') location.hash = 'runs';
}, true);

// Escape on the Running detail screen navigates back to the list.
document.addEventListener('keydown', (e) => {
  if (pageEscapeYields(e)) return;
  if (currentView() !== 'running') return;
  if (!el.runShell || !el.runShell.classList.contains('detail-open')) return;
  if (runsListOwnsEscape()) return;   // the Runs list's selection or menu owns Escape (D21)
  if (e.target?.closest?.('.wf-log-drawer')) return;                 // the step log drawer owns its Escape (closes itself)
  // The header cost's breakdown owns Escape while it is open (same reason as History's ⋯ menu).
  if (closeCostPop({ focusTrigger: true })) return;
  // The run page steps back to the list, in the slide only: side by side the list is already there.
  if (runsLayout() === 'slide') location.hash = 'runs';
}, true);

// Escape on a project page navigates back to the list — never from inside the Memory editor (Escape there is the textarea's).
document.addEventListener('keydown', (e) => {
  if (pageEscapeYields(e)) return;
  if (document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;   // an open menu or picker (in <body>: the side column's Chats list too) closes first
  if (currentView() !== 'projects') return;
  if (!el.projShell || !el.projShell.classList.contains('detail-open')) return;
  if (e.target && typeof e.target.closest === 'function' && e.target.closest('.mem-editor')) return;
  void leaveProjDetail();
}, true);

// ---- Report this run --------------------------------------------------------
// The modal renders the EXACT payload POST /api/pipelines/:id/report returns, and
// nothing leaves the machine until the user presses Copy, Download, or the issue
// link. Every reason/opt-in/expectation change re-asks the server, so the preview is
// never a stale approximation of what would be sent.
//
// Two invariants make that true rather than aspirational (D24):
//   * `token` — only the newest response is allowed to paint. Two quick checkbox
//     toggles can land out of order, and the loser must not repaint the preview.
//   * the issue link's `href` is STRIPPED while a rebuild is in flight. `expectation`
//     is bound to `input` (debounced), not `change`: `change` fires on the blur that
//     the mousedown on the link itself causes, so a `change` binding would navigate
//     with the previous href and silently drop the text the user just typed.
//
// One Escape never both closes this modal and sends the detail screen back to its list:
// the capture-phase route guards above stand down while a pop-up is up (dialogOpen), and
// capture listeners on `document` run before its bubble listeners — modal-guard's Escape
// among them — even for an event dispatched AT `document` (DOM spec; jsdom 29 does the same).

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

/** Park the link + preview while a fresh payload is being built. */
function reportPending() {
  reportState.payload = null;
  reportState.issue = null;
  el.reportPreview.textContent = previewText(null);
  el.reportIssue.removeAttribute('href');
  // A previously filed issue describes the OLD payload. The link stays reachable in
  // the new tab it opened; leaving it under a preview it no longer matches would not.
  el.reportFiled.hidden = true;
  el.reportFiled.replaceChildren();
}

async function refreshReport() {
  // A rebuild already queued behind the debounce is superseded by this one: it was
  // armed against older form values, and letting it land would blank the preview
  // back to "Building the report…" a beat after a fresh one had just painted. This
  // is the single sink every rebuild passes through (open :21233, the select :21259,
  // the opt-ins :21277, the debounce timer :21271), so one guard covers them all.
  // A no-op when refreshReport is itself the timer callback — that id has fired.
  clearTimeout(reportState.debounce);
  // Why: Only the newest answer may paint: a late one would show, and copy, paths or a prompt just unticked.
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
    // Why: Landing last, an older answer would give the link a report that still holds what was just unticked.
    if (token !== reportState.token) return;          // a newer request already won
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
  // The browser fallback is offered only once the server has told us gh cannot do it.
  el.reportIssue.hidden = true;
  el.reportReason.replaceChildren(...renderReasonOptions({ doc: document }));
  el.reportOptins.replaceChildren(renderOptIns({ doc: document, include: reportState.include }));
  el.reportModal.classList.remove('hidden');
  reportGuard.opened();
  el.reportReason.focus();
  refreshReport();
}

// A no-op when nothing is open, like closeStopModal/closeShipItModal: the teardown
// paths (showView, closeHistDetail) call it unconditionally on every navigation.
function closeReportModal() {
  if (!el.reportModal || el.reportModal.classList.contains('hidden')) return;
  clearTimeout(reportState.debounce);
  reportState.token += 1;            // orphan any in-flight response
  el.reportModal.classList.add('hidden');
  reportState.payload = null;
}

// A form: a backdrop click never closes it; Escape asks once the reason, the text or an opt-in changed.
// While "Create GitHub issue" is out, Cancel and Escape wait for its answer.
const reportGuard = guardModal(el.reportModal, { kind: 'form', close: () => closeReportModal(), busy: () => reportState.filing });

/** Best-effort clipboard write; returns whether it landed. Mirrors copyLogToClipboard. */
function reportCopyText() {
  return writeClipboard(window, el.reportPreview.textContent);
}

el.reportClose.addEventListener('click', () => reportGuard.cancel());
el.reportReason.addEventListener('change', refreshReport);
el.reportExpectation.addEventListener('input', () => {
  clearTimeout(reportState.debounce);
  // Why: An answer on its way must not paint: its issue link would lack the text just typed.
  // Why: An answer still on its way would bring the link back without the text that was just typed.
  reportState.token += 1;   // orphan anything already in flight
  reportPending();          // strips the href and nulls the payload NOW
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

// D23: the issue body ASKS the reporter to paste the full JSON, so put it on the
// clipboard as part of this very click. Fire-and-forget — the anchor's default
// navigation must not wait on a promise, or the browser drops the user gesture and
// the popup blocker eats the new tab.
el.reportIssue.addEventListener('click', () => {
  if (!reportState.payload) return;
  reportCopyText();
});

// ---- Create GitHub issue ----------------------------------------------------
// The primary action. Worca files the issue server-side with `gh issue create`,
// which is the only way the FULL report gets in: a prefilled issues/new URL dies at
// ~8 KB encoded and half of all real runs serialize larger than that, so the browser
// path can never do better than ask the reporter to paste the JSON in by hand.
//
// The payload is rebuilt server-side from the run id — this click sends the same
// reason/expectation/opt-ins the preview was built from, never the preview itself.

/** What the reporter can DO about each failure kind the route reports. */
const GH_ISSUE_HINTS = {
  'no-gh': 'The GitHub CLI (gh) is not installed, so worca could not file the issue.',
  auth: 'gh is not logged in, so worca could not file the issue. Run `gh auth login`.',
  'no-repo': 'No GitHub repository is configured to report to.',
  failed: 'GitHub refused the issue.',
};

/** Show the filed issue in the modal: the new tab may have been blocked. */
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
  // Filed: nothing here is unsaved any more — the way out says Close and asks nothing.
  el.reportClose.textContent = 'Close';
  reportGuard.markClean();
}

el.reportCreate.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  // Same gate as the link's href (D24): never file a payload the preview is not showing.
  if (!reportState.payload) return flashLabel(btn, 'Not ready yet');

  // Open the tab INSIDE the user gesture. A popup blocker only honours a synchronous
  // window.open, and filing is a network round-trip away; the tab is parked on blank
  // and either redirected to the new issue or closed. `null` means blocked — the
  // issue still gets filed, and showFiledIssue hands over the link instead.
  let tab = null;
  try { tab = window.open('', '_blank'); } catch { tab = null; }

  // dataset.label is flashLabel's convention: read it so a flash still in flight
  // cannot become the restored label, and kill its timer so it cannot fire over us.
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
    // gh could not do it: fall back to the browser link, which the route sent along.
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
  // First Blob download in the UI: build it, click a detached anchor, revoke.
  const blob = new Blob(reportBlobParts(reportState.payload), { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  // The server names the file (reportFilename, run-report.mjs) so the name has ONE
  // definition; fall back only if an older server omitted it.
  a.download = (reportState.issue && reportState.issue.filename)
    || `worca-run-report-${reportState.pipelineId}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
});

// The shared viewer with a plain string: errors, notices, anything that is text.
function showViewer(title, text) {
  setViewerFull(false);
  el.viewerFull.hidden = true;
  el.viewerTitle.textContent = title || 'Saved pipeline';
  // Only hideViewer cleared this, so an artifact fetch that failed rendered its
  // error string — and any saved pipeline opened next without closing the modal —
  // in a shell with no padding, border or scroll container.
  el.viewer.classList.remove('holds-artifact');
  el.viewer.textContent = text;
  el.viewerCard.classList.remove('hidden');
  viewerGuard.opened();
  el.viewerCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// Full screen for a typed artifact (a C4 diagram, a deck, a PDF, an image): the browser's own full
// screen on the modal's card where the Fullscreen API is available, else the card fills the window.
// Either way `.is-full` is the one class the CSS keys on, so the two paths look the same.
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
// Esc in browser full screen leaves it without a keydown reaching the page: follow the browser.
document.addEventListener('fullscreenchange', () => {
  const card = el.viewerCard.querySelector('.card');
  if (!document.fullscreenElement && el.viewerCard.classList.contains('is-full') && card && card.requestFullscreen) setViewerFull(false);
});
function hideViewer() {
  setViewerFull(false);
  el.viewerCard.classList.add('hidden');
  el.viewer.classList.remove('holds-artifact');
  // `.hidden{display:none}` does NOT unload an iframe: a framed deck keeps its
  // timers running, keeps fetching and keeps any narration audio playing until
  // the modal is next opened with different content. Same for an <embed> PDF.
  el.viewer.replaceChildren();
}
// Read-only: a backdrop click (press and release on the overlay) or Escape closes it.
const viewerGuard = guardModal(el.viewerCard, { kind: 'viewer', close: () => hideViewer() });
el.viewerClose.addEventListener('click', hideViewer);

// Delegated: an artifact log line (`.log-artifact`) opens in the viewer. The run
// context rides on the enclosing log pane's `_artifactCtx` (set by the live card
// and the History detail), so one listener serves every pane.
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('.log-artifact');
  if (!a || !a.dataset.path) return;
  e.preventDefault();
  let node = a, ctx = null;
  while (node) { if (node._artifactCtx) { ctx = node._artifactCtx; break; } node = node.parentElement; }
  if (ctx) openRunArtifact(ctx, a.dataset.path, a.dataset.kind || null);
});

/** Every live run, workspace scans and agent jobs included (the badge counts them all). */
function liveRuns() {
  return [...runs.values()].filter(isLive);
}

// A finished PIPELINE lingers iff it finished live (in `lingering`) and is unacknowledged.
function isLingering(r) {
  return isPipelineRun(r) && !isLive(r) && lingering.has(r.runId) && !acknowledged.has(r.runId);
}

// The Runs list's live rows, the sidebar's child tabs and their roll-up dot. PIPELINES ONLY (Q&A #1):
// workspace scans and agent-generation jobs are wizard-local progress, not runs a person can open. Live
// pipelines, PLUS lingering ones (finished, not looked at yet) and PAUSED ones (parked, resumable).
function pipelineTabRuns() {
  return [...runs.values()]
    .filter((r) => isPipelineRun(r) && (isLive(r) || isLingering(r) || isPaused(r)))
    .sort(cmpTabRuns);
}

// Ordering (spec): needs-attention → running/starting → finished-unread;
// newest-created first within a group. STABLE while running: log activity
// never reorders (orderKey is assigned once in makeRun, never bumped).
function tabGroupRank(r) {
  if (openQuestion(r)) return 0;
  if (isLive(r)) return 1;
  return 2; // lingering finished
}
function cmpTabRuns(a, b) {
  const g = tabGroupRank(a) - tabGroupRank(b);
  if (g) return g;
  return (b.orderKey || 0) - (a.orderKey || 0);
}

newRunForm.mountAttachedRequirements();

// ---------------------------------------------------------------------------
// Scheduled runs (tickets, not pipelines). One view controller serves the Schedules view
// AND the Runs list's scheduled rows (next 24 hours); both read GET /api/schedules.
// ---------------------------------------------------------------------------
const SCHEDULED_GROUP_WINDOW_MS = 24 * 3600 * 1000;
let schedulesPipelinesTimer = null;   // pipelines-changed: the debounced Schedules page reload
/** What a scheduled item runs against, by name only (the Schedules page rows): the workspace, 'No project', else the
 *  project (or its folder's last part). */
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
    // The run sequences (plan 04) the page draws under One after another; a run-groups load repaints the page.
    runGroups: () => state.runGroups || [],
    // The empty state's example cards and the series Edit open the New schedule dialog; a ticket's Change time /
    // Change… / Reschedule open the schedule sheet.
    openExample: (ex) => openScheduleExample(ex),
    editSeries: (s) => editSeries(s),
    changeTicket: (t) => changeTicket(t),
    workflowLabel: (id) => {
      const opt = el.workflowSelect ? [...el.workflowSelect.options].find((o) => o.value === id) : null;
      if (opt) return opt.textContent.trim();
      return { [DEFAULT_WORKFLOW_ID]: DEFAULT_WORKFLOW_NAME, [LEAN_WORKFLOW_ID]: LEAN_WORKFLOW_NAME, [AUTO_WORKFLOW_ID]: AUTO_WORKFLOW_NAME, [MEMORY_DEFRAG_WORKFLOW_ID]: MEMORY_DEFRAG_WORKFLOW_NAME }[id] || id;
    },
    onCounts: (c) => paintScheduleCounts(c),
    // Who made / changed a schedule, under the same display rule as runs (shared sign-ins only).
    personLabel: (v) => personLabel(v),
    personShown: (v) => personShown(v),
    // A started run opens its live monitor (the ticket id IS the runId); a finished one opens
    // its saved page, or the Runs list when its project is unknown here.
    openRun: ({ runId, pipelineId, projectDir, projectKey }) => {
      // Why: A resumed run leaves its older copy under the ticket id: asked first, that id opens the stopped copy.
      const live = pipelineId ? latestPipelineRun(pipelineId, { currentBoot: true }) : null;
      if (live && !RD_TERMINAL.includes(live.status)) { location.hash = `running/${live.runId}`; return; }
      // A resume ticket's runId is the TICKET id — no live run carries it, so fall
      // through to the resumed pipeline's History detail instead of a bogus card.
      if (runId && runs.has(runId)) { location.hash = `running/${runId}`; return; }
      const proj = (state.projects || []).find((x) => x && x.path === projectDir);
      // No folder known here: a run sequence names only its project's key, a workspace chain member its history key.
      const key = proj ? proj.key : projectKey || null;
      if (key && pipelineId) location.hash = `history/${histDetailParam({ id: pipelineId, projectKey: key })}`;
      else goRunsList();
    },
    // Plan 04 C10: a stopped run sequence's feed item opens its group page: the group one of whose members has the notice's
    // run or ticket. None found (the groups not loaded, the member retried since), no Open.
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

// Requirements (plans/requirements-design.md section 6): the page module owns its host; app.js routes and relays frames.
const requirementsView = createRequirementsView({
  host: $('#requirements-host'),
  subEl: $('#requirements-sub'),
  msgEl: $('#requirements-msg'),
  // who: the signed-in person on a shared deployment (the start-before-Ready dialog's "Recorded as"), else nobody
  // openRun: a started run is where the person goes next (the run page, #running/<runId>)
  // confirm: the model switch asks it (9c board 4), in the shared confirm modal
  // engineRows: the run setup's model picker reads each harness's readiness through it
  deps: { route: (p) => { location.hash = p ? `#requirements/${p}` : '#requirements'; }, who: () => viewer.name, openRun: (runId) => { location.hash = `#running/${runId}`; },
    confirm: (o) => confirmModal(o), engineRows: readyEngineRows },
});
// Turning the flag off while the page is open leaves it for Chat (a hidden page must not stay up).
onFlagChange('requirements', (on) => { if (!on && currentView() === 'requirements') showView('chat', ''); });

// Design (behind the design flag): the page module owns `#design/<id>`; `#design` itself is
// the Chat home's Design tab with Your designs open (an alias, showView and enterChatView). app.js routes and relays
// the design-* frames and hello's design list. A design opens as its chat (docs/design.md, "In the chat"): the Chat page's design
// slot holds its dock, the tool panel's Design tab its stage.
const designSendWs = (obj) => { const s = state.ws; if (s && state.wsReady) { try { s.send(JSON.stringify(obj)); } catch { /* ignore */ } } };
const DESIGN_HASH_RE = /^#?design\/(d_[0-9a-f]{12})$/;
/** A design's chat: `#chat/<its thread>`. A design whose chat is gone (Delete all chat history) gets it back first; one
 *  that cannot be read keeps a person on the Chat home (`#chat`, a tile of its list) with the list open and read
 *  again, adding no history entry; from anywhere else it goes to `#design`. */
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
    // A chat can hold several designs: the one opened becomes its active design before the chat loads. A refusal (a
    // reply running) opens the chat on the design it shows. The chat on screen loads nothing on the same hash: refresh it.
    if (threadId && j.design.threadId === threadId) {
      const sw = await fetch(`/api/ask/threads/${encodeURIComponent(threadId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeDesignId: designId }) }).catch(() => null);
      if (sw && sw.ok) chatPage.askPanel?.refreshDesign(threadId);
    }
  } catch { threadId = null; }
  // A home tile whose design cannot be read (deleted elsewhere): the home stays, its list reloaded. Pushing #design
  // would come back to #chat through two swaps: two #chat entries, and a Back that does nothing.
  if (!threadId && location.hash === '#chat') { chatPage.chatHome?.showDesign({ designs: true }); return; }
  const target = threadId ? `chat/${threadId}` : 'design';
  // Why: Pushed instead of swapped, Back would land on this address and be sent on again, with no way past it.
  if (DESIGN_HASH_RE.test(location.hash)) location.replace(`#${target}`);
  else location.hash = target;
}
/** The design pages' links: a design's own address opens its chat; anything else is a hash. */
const designNavigate = (hash) => {
  const m = DESIGN_HASH_RE.exec(String(hash));
  if (m) void openDesignChat(m[1]);
  else location.hash = String(hash).replace(/^#/, '');
};
// A bad `#design/<x>` (no design id) goes to `#design`, swapped as openDesignChat's: pushed, Back would land on the bad
// address again, be sent on again, and never get past it.
const designView = mountDesignView({ win: window,
  route: (p) => {
    const target = p ? `#design/${p}` : '#design';
    if (!p && /^#design\/./.test(location.hash)) location.replace(target);
    else location.hash = target;
  },
  openDesign: (id) => openDesignChat(id) });
/** The design chat on screen: { threadId, studio, designs } (design/studio.mjs; its active design's studio, and the
 *  chat's designs), or null. The ask panel mounts and unmounts it. */
let designStudio = null;
let designKind = null;   // the tool panel's Design tab (tool-design.mjs), registered with the panel's kinds
// The proof hook (tools/verify-design-stage-cdp.mjs): a frame as the socket would push it; the open design chat's stage.
window.__design = { view: designView, pushFrame: (f) => { designStudio?.studio.pushFrame(f); }, stage: () => designStudio?.studio.stage() || null };
/** One Design tab per design (design/design-tabs.mjs): which tab a design shows in, and the tabs of designs that left. */
/** What a design chat remembers of its Design tab: seen markers and the stage view (design/design-memory.mjs). */
const designMemory = createDesignMemory({ storage: localStorage });
const designTabs = createDesignTabs({ panel: () => toolPanel, model: () => toolModel, memory: designMemory });
/** A design's title from the chat's designs on screen, else null. */
const designTitleOf = (designId) => (designStudio?.designs || []).find((d) => d && d.id === designId)?.title || null;
/** The tool panel's Design tab of design `designId` of this design chat: open, beside the chat. */
function showDesignStage(threadId, designId) {
  return designTabs.show(threadId, designId, designTitleOf(designId));
}
const designChatHost = {
  enabled: () => flagOn('design'),   // Design off: a design chat reads as a plain transcript, and Design starts nothing
  mount(slot, { threadId, designId, designs = [], onSwitch = null, setTitle, headSlot, setComposer }) {
    designChatHost.unmount();
    // A delete reads the chat again: it shows its next design, or none (the server's design-attached frame does the same).
    const studio = createDesignStudio({ doc: document, win: window, host: slot, headSlot, designId, designs, onSwitch, fetch: (...a) => fetch(...a), sendWs: designSendWs,
      confirm: (o) => confirmModal(o), prompt: (o) => promptModal(o), navigate: designNavigate,
      createChat: createDesignChat, showStage: () => showDesignStage(threadId, designId), setTitle, setComposer,
      onCards: () => chatPage.designChatCards.repaint(), onDeleted: () => chatPage.askPanel?.refreshDesign(threadId), memory: designMemory });
    studio.title = (designs.find((d) => d && d.id === designId)?.title) || '';   // a Design tab with no design yet takes it
    // Why: With the studio already up, a tab that comes forward would make its own design the active one.
    designTabs.sync(threadId, designs, { keep: designId });
    designStudio = { threadId, studio, designs };
    repaintChatNav();                 // a design chat: the how-it-works area follows it
    designKind?.ready(threadId);      // a Design tab the panel mounted before the studio existed, or this design's own
    toolPanel?.onContextChange();     // a design chat's tools open in its design's folder (toolPageContext chatDesign)
    // The Design tab opens itself only for a design this chat has not shown yet (or a head switch's hand-over); a chat the
    // person left comes back as they left it, open or closed, and the panel's own follow restores that (design-tabs.remember).
    void designTabs.remember(threadId, designId, designTitleOf(designId));
  },
  unmount() { const d = designStudio; designStudio = null; d?.studio.destroy(); if (d) { chatPage.designChatCards.repaint(); repaintChatNav(); } },
  /** The chat's designs changed with the same one showing: the head's switch repaints, a deleted design's tab closes and
   *  a renamed one takes its title. */
  setDesigns(list) {
    if (!designStudio) return;
    designStudio.studio.setDesigns?.(list);
    if (!designStudio.threadId) return;
    designStudio.designs = Array.isArray(list) ? list.slice() : [];
    designStudio.studio.title = designTitleOf(designStudio.studio.designId) || '';
    designTabs.sync(designStudio.threadId, list, { keep: designStudio.studio.designId });
  },
  /** The chat's last design went (ask-panel setDesign): its Design tabs close. */
  syncTabs: (threadId, list, o) => designTabs.sync(threadId, list, o),
};
// Turning the flag off leaves the Design page (a `#design/<id>` still opening) for Chat (a hidden page must not stay up).
onFlagChange('design', (on) => {
  chatPage.askPanel?.refreshChatFlags();
  if (!on && currentView() === 'design') showView('chat', '');
  updateNavCounts();
});

/** The workspace read-model, loaded once: a scheduled run card names "Workspace · <name>", not an id. */
function withWorkspaces() {
  return (state.workspaces || []).length ? Promise.resolve() : loadWorkspaces();
}

groupPane.wire();
if (typeof window !== 'undefined') {
  window.__np = Object.assign(window.__np || {}, { histItemBuilds: () => runItems.histItemBuilds, resetHistoryReload, openRunsSelected });
}

runsPage.wire();

// Keyboard or pointer, whichever was used last. Opening a run page focuses its bar's
// way back (setRdMode / setHdMode) so a keyboard user lands somewhere sensible; the
// browser then paints that as :focus-visible even after a click, which reads as a
// stuck hover. style.css hides the ring in the bars unless the keyboard is in use.
installInputMode(document);

el.runDetail?.addEventListener('click', onRdDelegatedClick);

// The sidebar no longer lists runs under Runs: the Runs page's own list (Needs you
// first) is always one click away, and the Runs badge carries the count. What is
// left is the phone roll-up: the hamburger's amber dot while the drawer is shut.
function renderPipelineTabs() {
  const needs = pipelineTabRuns().some((r) => openQuestion(r));
  const dot = $('#mbar-rollup'); if (dot) dot.hidden = !needs;
  $('#mbar-menu')?.setAttribute('aria-label', needs ? 'Menu: a pipeline needs your input' : 'Menu');
}

// Needs you, counted without building the list (this runs on every WS frame): the same rule
// as the Runs list's Needs-you group, over the same rows (runs-list.mjs countNeedsYou). The top
// bar's Activity badge applies the same rule to the Runs list's rows (activity-model.mjs activityModel) plus the Design
// builds, so its amber number is this one plus the builds that need you, while the Runs
// badge (countNeedsYou) stays runs only; `active` is every live run: the grey Runs number,
// Activity's running count. `designs` only while the design flag is on: hello lists the builds
// either way, and a #design/<id> row would then lead nowhere.
function runsNeedsInput() {
  return {
    live: pipelineTabRuns().map((r) => ({ runId: r.runId, pipelineId: r.pipelineId || '', status: r.status, ask: !!openQuestion(r), unread: isLingering(r),
      roundOf: runsRoundOf(r) })),   // a live fix round: its run is Working, not Needs you (runs-list needsYouItems, D5)
    history: Array.isArray(historyCache.historyAll) ? historyCache.historyAll : [],
    active: liveRuns().map((r) => ({ runId: r.runId })),
    designs: flagOn('design') ? designActivity.items() : [],
    // Plan 04 Δ1: a stopped run sequence needs you (one stop, one item).
    groups: needsYouGroups(),
  };
}
/** The run groups the Needs you and Activity lists read: the run sequences (a stopped one needs you). */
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
  alerts.updateBadge({ waitingRuns: needs });                 // D25: the title says the sidebar's number
  // One badge on Runs (D11): the amber Needs-you pill while anything needs you, else the live
  // count as a plain grey number. A zero is hidden; each element keeps its number.
  const nc = $('#nav-needs-count');
  if (nc) {
    // QA 6: the amber number alone. It sums mixed reasons (questions, PR problems, paused runs), so no "?".
    // The button's aria-label says it in words.
    if (!nc.querySelector('.nav-count-n')) {
      const num = document.createElement('span');
      num.className = 'nav-count-n';
      nc.replaceChildren(num);
    }
    nc.querySelector('.nav-count-n').textContent = String(needs);
    // A10: the count names itself too; the Runs button's aria-label stays the button's name.
    nc.setAttribute('role', 'img');
    nc.setAttribute('aria-label', `${needs} need${needs === 1 ? 's' : ''} you`);
    nc.hidden = needs === 0;
  }
  const c = $('#nav-running-count');
  if (c) { c.textContent = String(live); c.hidden = live === 0 || needs > 0; }
  // The rail shows no label and only one badge, so the button's own name has to carry
  // both numbers. aria-label as well as title: a title is a DESCRIPTION, and
  // name-from-contents would otherwise announce this button as bare "4".
  // Written in BOTH states so the two can never drift apart — but at zero it
  // degrades to the plain label, because "Runs — 0 live" is noise on a resting
  // sidebar, and zero is where most users are most of the time. The accessible
  // name still CONTAINS the visible label, so WCAG 2.5.3 holds.
  const rb = $('.nav button[data-nav="runs"]');
  if (rb) {
    const parts = [];
    if (needs) parts.push(`${needs} need${needs === 1 ? 's' : ''} you`);
    if (live) parts.push(`${live} live`);
    const t = parts.length ? `Runs: ${parts.join(', ')}` : 'Runs';
    // A tooltip only when it says more than the label beside it ("Runs" over "Runs" is
    // noise); the collapsed rail has no label, so it always gets one.
    const railed = !!rb.closest('.sidebar.collapsed');
    if (t !== 'Runs' || railed) rb.title = t; else rb.removeAttribute('title');
    rb.setAttribute('aria-label', t);
  }
  activityMenu?.refresh();       // the top bar's Activity badge (and its open list), from the same runs
}

// Single authoritative refresh for the sidebar counts. Only Runs and Schedules carry a
// number in the main menu. Runs is derived from the in-memory runs map (synchronous,
// always live); Schedules comes from one cheap /api/counts snapshot — NOT the full list
// endpoints. Counts are SET to absolute values, so this is safe to call redundantly
// (boot, every view switch, hello, each *-changed broadcast) without drift. Never throws.
async function refreshAllCounts() {
  updateNavCounts();                                     // Runs (in-memory, synchronous)
  renderPipelineTabs();   // sidebar tabs + roll-up update on every view switch / hello / broadcast
  let data;
  try {
    const res = await fetch('/api/counts');
    data = await safeJson(res);                          // safeJson(res) -> await res.json(); {} on failure
    if (!res.ok || !data) return;                        // keep last-known badges
  } catch {
    return;
  }
  if (Number.isFinite(data.archivedPipelines)) runsUi.archivedTotal = data.archivedPipelines;
  if (data.schedules) paintScheduleCounts(data.schedules);
}

// Schedules nav badges: grey = what is planned (waiting runs + repeating schedules), amber =
// UNREAD PROBLEMS in the activity feed (missed, failed, self-paused). Info items never count.
// True while anything is scheduled, missed, repeating or unread: the Schedules entry then
// shows in every interface mode (docs/ui-levels.md rule 2).
let schedulesInUse = false;
function paintScheduleCounts(c) {
  if (!c) return;
  if (Number.isFinite(c.unread)) alerts.updateBadge({ unreadProblems: c.unread });
  const inUse = !!((c.scheduled || 0) + (c.missed || 0) + (c.recurring || 0) + (c.unread || 0));
  if (inUse !== schedulesInUse) { schedulesInUse = inUse; paintLevelBanner(); }
  if (el.navSchedulesCount && Number.isFinite(c.scheduled)) {
    const n = (c.scheduled || 0) + (c.missed || 0);
    el.navSchedulesCount.textContent = String(n);
    el.navSchedulesCount.hidden = n === 0;               // a zero is hidden; the number stays
  }
  if (el.navSchedulesUnread && Number.isFinite(c.unread)) {
    el.navSchedulesUnread.textContent = String(c.unread);
    el.navSchedulesUnread.hidden = !c.unread;
  }
}

guides.wire();
// Test hook, added here: the object at the top of the file is built while this const is
// still in its temporal dead zone. `gsHops` is a hoisted declaration.
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, { gsRunPageHops, gsHops });

void loadOnboarding().finally(() => { gs.settled = true; });
void paintTeamNotice();
// Settings lives in the account menu (#acct-settings) and lights like a nav row while it is open.
// ── How it works: the per-area explainers (ui/public/how-it-works/). Created once the Getting started
// block above exists: it reads and writes gs.status and its Show me starts a Getting started tour.
// An explainer never writes into #gsSettingsMsg (setOnboardingPrefs does), so it has its own quiet POST.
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
// The Chats list's head is built by the panel (chats-column.mjs): it asks for its button when it mounts.
chatDeps.howtoButton = () => howItWorks.button('chat');

// ── Interface mode (docs/ui-levels.md) ──────────────────────────────────────
// simple | advanced | expert: a VIEW preference, server-rendered into <html data-level>.
// Static UI is gated by data-min-level + three CSS selectors; the renderers that
// build option lists or pick a default tab ask levelAtLeast() and repaint on
// `worca:level`. A page above the mode still opens (deep link, guide): the banner
// says so and offers the switch.
const levelCtl = createLevelController({
  save: async (level) => {
    const { ok, status, data } = await jsonResult('POST', '/api/settings', { uiLevel: level });
    return ok ? { ok, level: data.uiLevel } : { ok, error: status ? data.error || `HTTP ${status}` : refusalText(0) };
  },
  // A pick from the account menu's side menu that the server refused: the check went back, say why.
  onError: (error) => notify({ tone: 'err', title: failedTitle(error, 'Could not save the mode', 'The mode may not have been saved'), detail: error, key: 'ui-level-save' }),
  onClose: () => searchUnlock.modeClosed(),   // the search hand-off forgets a pick when the dialog closes (R-po-21)
});
// The lowest mode whose menu lists each page. Pages not named here are simple.
const VIEW_MIN_LEVEL = Object.freeze({
  stats: 'advanced', workspaces: 'advanced', 'workspace-create': 'advanced',
  'team-metrics': 'expert', 'team-policy': 'expert',
  schedules: 'advanced', marketplace: 'advanced', connectors: 'advanced', models: 'expert',
});
const SETTINGS_TAB_MIN_LEVEL = Object.freeze({ ask: 'advanced', guardrails: 'advanced', memory: 'advanced', presets: 'advanced' });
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
function paintLevelBanner() {
  const banner = document.getElementById('level-banner');
  const { key, min } = pageMinLevel();
  const above = !levelAtLeast(min);
  // The page you are on keeps its menu entry until you leave it, so "where am I" never vanishes.
  for (const b of $$('.nav button[data-nav]')) {
    const nav = b.dataset.nav;
    // Schedules is Advanced, but a run scheduled from Ask Worca in Simple keeps its entry (rule 2).
    keepVisible(b, (above && nav === router.currentShownView) || (nav === 'schedules' && schedulesInUse));
  }
  // Settings › Runs is long: type to keep only the cards that mention it.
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
/** Renderers that branch on the mode register a repaint here. */
function onLevelChange(fn) { levelListeners.push(fn); }
document.addEventListener('worca:level', () => {
  paintLevelBanner();
  paintSideEdges();              // rows came or went
  for (const fn of levelListeners) { try { fn(currentLevel()); } catch (e) { console.warn('[worca] level repaint failed', e); } }
});
// Test hook: lets a test call the router the way an in-app caller does.
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, { showView });
// Test hook: redraws the Providers tab the way its flows do (a Save, a sign-in, Refresh usage).
if (typeof window !== 'undefined') window.__np.repaintProviders = repaintProviders;
// CDP proofs (D12): flip a flag through the real API; every tab follows through the `flags` frame.
if (typeof window !== 'undefined') {
  window.__np = Object.assign(window.__np || {}, {
    flags: { set: (key, on) => mcpApi('PATCH', '/api/flags', { [key]: on }) },
  });
}
/** #948 s2: the top search says what it finds on the Chat page. */
function paintSearchPlaceholder() {
  const input = document.getElementById('tsearch-input');
  if (!input) return;
  const text = document.body.classList.contains('view-chat') ? 'Search chats or ask' : 'Search or ask';
  input.placeholder = text;
  input.setAttribute('aria-label', text);
}

settingsPage.wire();

// '#connectors/servers/<id>': the Servers view, then that server's row highlighted.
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
    // The page's pickers, forms and confirms are the Marketplace layers (connectors-layers.mjs), not #plugin-modal:
    // `shows(node)`: is this node still in the open dialog? A flow whose answer lands after the dialog's own Close, a
    // tab switch or another dialog opens nothing (skill-import.mjs). `afterClose(fn)`: the dialog's own Close (or
    // Escape) runs fn once, as the open step's Cancel (an Import preview's or an Update's staged copy is discarded).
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
// Boot paint of the account menu's mode row / Settings card. Here, not beside levelCtl: a first paint can
// dispatch worca:level, whose banner repaint reads currentShownView (declared just above).
levelCtl.paint();
// Feature flags: the shell came with them (data-flags + #flag-gates); a page restored from a stale
// cache corrects itself from the server (D6), and static [data-flag-chip] markup gets its chip (D9).
decorateFlagChips(document);
void mcpApi('GET', '/api/flags').then((r) => {
  if (r.ok && r.data && Array.isArray(r.data.flags)) applyFlags(Object.fromEntries(r.data.flags.map((f) => [f.key, f.on])));
});
// Renderers that branch on the mode. Registered here (after levelListeners exists); every callee
// is a hoisted function declaration.
onLevelChange(() => { refreshNewPipelinePickers(); });     // Simple lists Auto, Default and chat-saved workflows
onLevelChange(() => paintHiddenSettings());
onLevelChange(() => repaintOpenRunGroupLine());               // the Group row's "Add to group…" is Advanced (D18); both heads and their rows
onLevelChange(() => scheduleGroupPagePaint());                // the group page's Logs tab is Expert
onLevelChange(() => paintShelf());
onLevelChange(() => { reselectHiddenDetailTabs(); relayoutDetailTabs(); });
onLevelChange(() => {                                       // node decorations are expert detail
  for (const host of $$('.run-flow.gv-host')) { const slot = GRAPH_MOUNTS.get(host); if (slot && slot.m.repaint) slot.m.repaint(); }
});                          // tiles above the mode wear their level
onGitFlip((on) => { paintFormWorkMode(); reselectHiddenDetailTabs(); relayoutDetailTabs(); refreshHdFromRow(); { const hs = historyDetail.histDetailState; if (hs && hs.screen && hs.data && hs.record) void paintHdPublish(hs.screen, hs.record, hs.data); } { const r = rdOpenRun(); if (r && livePage.runDetailState && livePage.runDetailState.screen) repaintRunDetail(r); } const v = currentView(); if (on && (v === 'projects' || v === 'workspaces')) void refreshSyncChips(); if (!on && v === 'workspaces') for (const item of document.querySelectorAll('.ws-item[data-workspace-id]')) paintWsSyncItem(item); if (on && v === 'new' && state.runTarget !== 'workspace') void refreshBranches(selectedProjectPath()); if (!on && addDialogs.projAddMode === 'clone' && !addDialogs.cloneFollow) setProjAddMode('folder'); if (!on && projectsPage.projFilter !== 'all') { projectsPage.projFilter = 'all'; paintProjFilters(); } });
for (const t of ['input', 'change', 'click']) {
  document.getElementById('run-form')?.addEventListener(t, () => setTimeout(paintHiddenSettings, 0));
}

/** A design lives on the Chat page: a chat whose design is on screen (or still loading) is a Design route; the Chat
 *  home, its Design tab included, is Chat's. Only How it works follows this (the sidebar has no Design row). */
function isDesignRoute(name, param) {
  if (name !== 'chat') return false;
  const p = String(param || '');
  const thread = p.split('/')[0];
  // A design chat still loading reads its chats-list row, so the Design guide stays from one design chat to the next.
  return Boolean(thread && (designStudio?.threadId === thread || chatPage.askPanel?.designChatLoading(thread)));
}

// New run (#runs-new, the Runs page head): the way to the #new page (the sidebar has no row for it). It
// routes exactly like a nav row — hash-first, and a direct showView when the hash already says
// #new — but carries no data-nav, so the router never lights it as the open page.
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
$('#runs-new')?.addEventListener('click', () => {
  if (location.hash.slice(1) === 'new') showView('new');
  else location.hash = 'new';
});

// Activity (#topnav-activity, activity-menu.mjs): what needs you and what happened lately, a list with no actions.
// Its badge repaints with the Runs badge (updateNavCounts) from activityModel over the Runs list's rows plus the Design
// builds (designActivity, while the design flag is on), so its amber number is the Runs badge's plus the builds that
// need you. The open popover reads the same rows. A row routes like any page link: the route hides the Chat page when
// it is the one showing.
function activityRuns() {
  return {
    live: pipelineTabRuns().map(runsLiveItem),
    history: runsHistItems(Array.isArray(historyCache.historyAll) ? historyCache.historyAll : []),
    active: liveRuns().sort(cmpTabRuns).map(runsLiveItem),
    designs: flagOn('design') ? designActivity.items() : [],
    // Plan 04 Δ1: a stopped run sequence needs you (one stop, one item), as on the Runs badge.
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

// The screensaver: the Settings › Appearance switch and its Start after time (screensaverPref), and the runs
// counted as the Runs list counts them. Chats arrive through onAskFrame; the open chat's unread dot through askPanel.
awayScreensaver = createAwayScreensaver({
  doc: document, win: window,
  getState: () => {
    const live = liveRuns();
    const asking = live.filter((r) => r.pendingQuestion != null);
    const lingered = [...runs.values()].filter(isLingering);
    return {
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

// Settings tabs are hash-first, exactly like the nav buttons: the single
// hashchange listener drives showView, so a click renders once.
el.settingsTabs?.addEventListener('click', (e) => {
  // A card link is a plain hash link; picking the same one again fires no hashchange, so land on it by hand.
  const link = e.target.closest && e.target.closest('.settings-sub a');
  // A modifier click opens the link elsewhere and leaves this page alone.
  const plain = !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  if (link && plain && location.hash === link.getAttribute('href')) showView('settings', location.hash.slice('#settings/'.length));
  const btn = e.target.closest && e.target.closest('button[data-tab]');
  if (!btn) return;
  const param = settingsParamFor(btn.dataset.tab);
  const target = param ? `settings/${param}` : 'settings';
  // Hash already equal (e.g. re-clicking the active tab) fires no hashchange.
  if (location.hash.slice(1) === target) showView('settings', param);
  else location.hash = target;
});

router.listen();

// ---------------------------------------------------------------------------
// Live timer: tick running runs once a second so timers advance without events.
// ---------------------------------------------------------------------------
function timerTick() {
  try { paintAwayMenuRow(); } catch { /* the row moves with the clock (away hours start and end) */ }
  try { awayScreensaver?.tick(); } catch { /* an easter egg must never break the tick */ }
  // The Away mode pill counts down while the run WAITS on a question, which the loop below skips.
  try { const open = rdOpenRun(); if (open && livePage.runDetailState.screen) paintRdAwayPill(livePage.runDetailState.screen, open); } catch { /* a closed test window must not throw from a timer */ }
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
      // The header's elapsed (`.run-time`).
      for (const timeEl of host.querySelectorAll('.run-time')) timeEl.textContent = elapsed;
      // Run 06: the Progress card's Time numeral (paintRovNums tags it while it ticks), as number and unit spans.
      for (const el of host.querySelectorAll('.rov-time')) setNumeral(el, elapsed || '0s');
      // Run 08 (C6): the Now card's step times (paintRovNow tags them while the run works): a step's own time, its
      // side-by-side rows never added up (stepRunMs).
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
// Test hook: a suite drives the 1 s tick itself instead of waiting a real second.
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, { timerTick });
// In a real browser, setInterval returns a numeric id and this timer simply runs
// for the page's lifetime. Under node:test the jsdom harness imports THIS module,
// where bare `setInterval` resolves to Node's global and returns a Timeout that
// would keep the event loop open and hang the test process. unref() — guarded
// because the browser's numeric id has no such method — lets the test subprocess
// exit cleanly with zero effect on browser behaviour.
if (_timerTick && typeof _timerTick.unref === 'function') _timerTick.unref();

chatPage.wire();   // the logo, and the test hooks

// ---- Ask Worca seams (§10.2) ----------------------------------------------

/** Ask Worca's "Open in composer" and the top-bar search's workflow rows: the Workflows view opens the
 *  saved row by its address (#workflows/<id>); the view asks before discarding an unsaved canvas.
 *  `reveal` (a chat card's way in, #1126): the Library then opens on the row's folder and flashes it. */
async function openWorkflowFromAsk(workflowId, { reveal = false } = {}) {
  if (reveal) wfvRevealId = String(workflowId);
  location.hash = `workflows/${workflowId}`;
  return true;
}

presets.wire();

// Git event automations (automations-view.mjs, docs/git-automations.md). A project page's Automations tab holds the
// project's switches and rules; Settings › Automations is the overview across projects.
const automationsFail = (res, title, lost) => { if (!res.ok) notify({ tone: 'err', title: failedTitle(res.status, title, lost), detail: (res.data && res.data.error) || `HTTP ${res.status}` }); };
const automationsErr = (r) => Object.assign(document.createElement('p'), { className: 'hint err', textContent: (r.data && r.data.error) || `HTTP ${r.status}` });
/** Approve a waiting plan: the confirm, then the fix run. */
async function approveAutomation(ev) {
  if (!(await confirmModal({ title: 'Approve', message: `Start the fix for #${ev.number} with the proposed plan? Worca opens a draft pull request when it is done.`, confirmLabel: 'Start the fix' }))) return;
  automationsFail(await mcpApi('POST', `/api/automations/events/${encodeURIComponent(ev.id)}/approve`, {}), 'The fix did not start', 'The fix may not have started');
}
/** A waiting event: start it now past its limits, or take it out of the queue. */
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

// Project page › Automations. `sec` is the tab's section; a reload repaints it in place.
let pdAutomationsSeq = 0;
async function buildPdAutomations(sec, key) {
  sec.classList.add('pd-sec-automations');
  const proj = projectByKey(key);
  if (!proj) return;
  const seq = ++pdAutomationsSeq;
  await buildAutomationsTab(sec, { target: { projectDir: proj.path }, where: 'this project', stale: () => seq !== pdAutomationsSeq,
    reload: () => buildPdAutomations(sec, key), openRun: (ev) => openAutomationRun(ev, key) });
}
// Workspace page › Automations: the same tab over every member's repository; an issue starts a workspace run.
let wdAutomationsSeq = 0;
async function buildWdAutomations(sec, id) {
  sec.classList.add('pd-sec-automations');
  const seq = ++wdAutomationsSeq;
  await buildAutomationsTab(sec, { target: { workspaceId: id }, where: 'this workspace', stale: () => seq !== wdAutomationsSeq,
    reload: () => buildWdAutomations(sec, id),
    // An issue's run is the workspace's; a PR's review ran in its member's project.
    openRun: (ev, data) => openAutomationRun(ev, (ev.kind === 'pr' && (data.repos || []).find((m) => m.repo && m.repo.toLowerCase() === String(ev.repo || '').toLowerCase())?.projectKey)
      || `workspaces/${id}`) });
}
/** One Automations tab: `target` is { projectDir } or { workspaceId }, the query and every write's body. */
async function buildAutomationsTab(sec, { target, where, stale, reload, openRun }) {
  const q = new URLSearchParams(target).toString();
  const [r, wf] = await Promise.all([mcpApi('GET', `/api/automations?${q}`), mcpApi('GET', '/api/workflows')]);
  if (stale() || !sec.isConnected) return;
  if (!r.ok) { sec.replaceChildren(automationsErr(r)); return; }
  const workflows = (wf.ok && Array.isArray(wf.data?.workflows) ? wf.data.workflows : []).map((w) => ({ id: w.id, name: w.name || w.id }));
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
        { id: 'maxConcurrent', label: `Runs at a time in ${where}`, value: String(l.maxConcurrent), hint: '1 to 10. Past it, new events wait and start when a run ends.' }] });
      if (!v) return;
      fail(await mcpApi('PATCH', `/api/automations/rules/${encodeURIComponent(rule.id)}`,
        { limits: { dailyRuns: v.dailyRuns, maxCostUsd: v.maxCostUsd, maxConcurrent: v.maxConcurrent } }), 'Could not change the limits', 'The limits may not have changed');
      await reload();
    },
    onApprove: async (ev) => { await approveAutomation(ev); await reload(); },
    onStartNow: async (ev) => { await startAutomationNow(ev); await reload(); },
    onRemoveQueued: async (ev) => { await removeAutomationQueued(ev); await reload(); },
    onOpenRun: (ev) => openRun(ev, r.data),
    onAddRule: async () => {
      const v = await promptModal({ title: 'Add rule', confirmLabel: 'Add rule', fields: [
        { id: 'when', label: 'When', value: 'issue.opened:propose', options: [
          { value: 'issue.opened:propose', text: 'An issue is opened → triage, then propose a fix or a plan', group: 'Issues' },
          { value: 'issue.opened:fix', text: 'An issue is opened → full fix, draft PR', group: 'Issues' },
          { value: 'issue.opened:run', text: 'An issue is opened → run a workflow', group: 'Issues' },
          { value: 'issue.opened:triage', text: 'An issue is opened → run a workflow, post one comment and set labels', group: 'Issues' },
          { value: 'pr.opened:review', text: 'A PR is created or ready → review it', group: 'Pull requests' },
          { value: 'pr.opened:run', text: 'A PR is created or ready → run a workflow', group: 'Pull requests' }] },
        { id: 'workflowId', label: 'Workflow (for "run a workflow"; for the comment and labels rule, Default is the ready-made triage workflow)', value: DEFAULT_WORKFLOW_ID,
          options: [{ value: DEFAULT_WORKFLOW_ID, text: DEFAULT_WORKFLOW_NAME }, ...workflows.filter((w) => w.id !== DEFAULT_WORKFLOW_ID).map((w) => ({ value: w.id, text: w.name }))] },
        { id: 'labels', label: 'Only with these labels', placeholder: 'bug, regression', hint: 'Comma separated; empty: any.' },
        { id: 'excludeLabels', label: 'Skip issues with these labels', placeholder: 'status: in progress, wontfix', hint: 'Comma separated. Any one of them stops the rule.' },
        { id: 'comments', label: 'Run again on new comments (issues, run a workflow)', value: 'no', options: [{ value: 'no', text: 'No' }, { value: 'yes', text: 'Yes, a trusted author\'s new comment starts another round' }] },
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
      } : {};
      const res = await mcpApi('POST', '/api/automations/rules', { ...target, event, action,
        ...(action === 'run' || (action === 'triage' && v.workflowId !== DEFAULT_WORKFLOW_ID) ? { workflowId: v.workflowId } : {}),
        options,
        filter: { labels: v.labels, excludeLabels: v.excludeLabels, triggerLabel: v.triggerLabel, allowLogins: v.allowLogins,
          untrustedLabels: v.untrustedLabels },
        limits: { dailyRuns: v.dailyRuns, maxCostUsd: v.maxCostUsd, maxConcurrent: v.maxConcurrent } });
      fail(res, 'Could not add the rule', 'The rule may not have been added');
      await reload();
    },
  }));
}

// Settings › Automations: the overview. Each project row opens that project's Automations tab.
let automationsOverviewSeq = 0;
async function loadAutomationsView() {
  const host = document.getElementById('automations-body');
  if (!host) return;
  const seq = ++automationsOverviewSeq;
  if (!(state.projects || []).length) await loadProjects();
  const r = await mcpApi('GET', '/api/automations');
  if (seq !== automationsOverviewSeq) return;
  if (!r.ok) { host.replaceChildren(automationsErr(r)); return; }
  if (!(state.workspaces || []).length) { try { await loadWorkspaces(); } catch { /* names only */ } }
  if (seq !== automationsOverviewSeq) return;
  // A workspace's rules are keyed workspaces/<id>: its row opens the workspace's Automations tab.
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

// Settings › Runs › Smart run naming: the master switch is the flag itself, one source with Settings › Labs.
if (el.smartNamingSwitch) {
  window.__np.offSmartNamingSwitch?.();
  window.__np.offSmartNamingSwitch = bindFlagSwitch(el.smartNamingSwitch, 'smartRunNaming', {
    api: (method, body) => mcpApi(method, '/api/flags', body), msgEl: $('#smartNamingMsg') });
}

// The account menu's Keep awake row (UI/UX review F): the keepAwake setting (default on), painted by
// loadSettings. The whole row is the switch; a refused change shows as a toast and the row flips back.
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

// ---- The account menu's away row (the switches section) ----
// An "Away" switch (a menuitemcheckbox, checked = away). Turning it on while you count as here posts
// "I'm away now"; turning it off while you count as away, the away hours included, posts "I'm here"
// (which skips the rest of them). With per-person Away mode the server answers and stores the
// signed-in person's own switch, so this reads it the same way. Pause stays in Settings. Unread
// settings leave the row disabled; a click opens Settings › Runs.
let _awayRowSig = '';
let _awayRowBusy = false;
let _awayRowErr = '';             // the last failed click, kept in the tip until the next one
let _awayRowRead = false;         // the first GET has answered (until then the row keeps its first paint)
const awayRow = document.getElementById('acct-away');
function paintAwayMenuRow() {
  if (!awayRow || !_awayRowRead) return;
  const d0 = state.awayMode;
  const row = describeAwayRow({ config: d0 ? d0.config : null, toggle: d0 ? d0.toggle : 'auto', hereSince: d0 ? d0.hereSince : null, now: Date.now() });
  const sig = JSON.stringify([row, _awayRowBusy, _awayRowErr]);
  if (sig === _awayRowSig) return;                          // the 1 s tick repaints only on a change
  _awayRowSig = sig;
  const wasAway = acctState.away?.state === 'away';
  acctState.away = row;
  paintAwayRow(awayRow, row, { busy: _awayRowBusy, err: _awayRowErr });
  if (wasAway !== (row.state === 'away')) paintAccount();  // the violet dot and the label
}
/** The server's away-hours edge (night/hours-watch.mjs): a toast ("Away mode", the server's sentence), and a fresh status. */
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
  // settings-changed does the same; the newest refresh wins
  await refreshAwayBodies().catch((e) => notify({ tone: 'err', title: 'Could not refresh Away mode', detail: e.message, key: 'away-refresh' }));
  paintAwayMenuRow();
});

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------
syncSourceToggle();
const bootProjects = loadProjects();
void refreshAwayBodies().catch(() => {});   // the account menu's away row (and the New-run hint) need the user-level body
connectWS();
// Restore the New-Pipeline target (project | workspace). 'workspace' lazy-loads
// the workspace options + re-points the config panel; 'project' is the default.
const storedTarget = localStorage.getItem(LAST_TARGET_KEY);
const bootTarget = storedTarget === 'workspace' || storedTarget === 'none' ? storedTarget : 'project';
if (bootTarget !== 'project') setRunTarget(bootTarget);
else if (!storedTarget) bootProjects.then(() => { if (state.projectsLoaded && !state.projects.length && !localStorage.getItem(LAST_TARGET_KEY)) setRunTarget('none', { persist: false }); });
// The Chat page (chat/chat-page.mjs): its cards, its panel and the column beside other pages, before the boot route below.
chatPage.mount();

// Command summaries (#911), the account menu's Keep awake row, the screensaver and Settings › Memory's model link (a
// later settings read repaints it, loadSettings): read the person's switches once.
Promise.resolve().then(() => fetch('/api/settings')).then((r) => safeJson(r)).then((d) => {
  setChatSummariesPref(d && d.chat);
  paintKeepAwakeRow(!(d && d.keepAwake === false));
  setChatLinksPref(!(d && d.chatLinksInPanel === false));
  setPreviewPortGate(d);
  if (setWorcaBox(d && d.box)) paintRunExecEnv();   // New run's "not sandboxed" note needs the box
  paintMemoryModelLink(d);
  paintScreensaver(d && d.screensaver);
}).catch(() => { setChatLinksPref(true); /* null (not read yet) already counts as on; this marks the setting read */ });
onFlagChange('commandSummaries', () => { chatPage.askPanel?.refreshCommandCards(); repaintJobs(); });
// One delegated handler for every Summaries / Raw switch (Logs tab, History Logs, both drawers, Chat's run
// panel): they are cloned on every build, so per-node listeners would be lost on each rebuild.
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('.log-view-seg button[data-log-view]');
  if (b) setLogView(b.dataset.logView);
});
onFlagChange('commandSummaries', () => applyLogView(document, logView()));
chatPage.mountHome();

// Every part a page needs exists by now: open the page the address names.
router.start();
refreshAllCounts();
refreshBudget();
startBudgetTick();
void loadWhoami();
void refreshVersionStatus();   // sidebar "Update available" marker (#841)
// ...and again when the tab regains focus, so a tab left open for days still sees a new release. A GET
// only: the server's cache decides whether npm is asked.
window.addEventListener('focus', () => { void refreshVersionStatus(); });
// Credential broker badges ("your key / no key" on model pickers): fetched at boot and
// again when the tab regains focus — people add keys on the key page in another tab.
// Pickers already on screen repaint once the answer changes what they show.
{
  const repaintPickers = () => {
    if (currentView() === 'new') refreshNewPipelinePickers();
    // A re-read never redraws a card on screen (what was typed stays); it draws one only into a Providers tab that
    // a failed read left empty, where nothing is lost.
    if (currentView() === 'models') void loadModelsView().then(() => { if (!el.providersList?.firstElementChild) paintProvidersTab(); });
  };
  loadCredentials().then((d) => { if (d) repaintPickers(); });
  window.addEventListener('focus', () => { loadCredentials().then((d) => { if (d) repaintPickers(); }); });
}

// Tool panel (issue 1064): the terminal pane's column, now with tabs. Terminal, Design and Files register here; slice
// 2's Browser registers the same way (toolKinds.register) and its header icon slot lights up. No network until the panel
// is first opened (or was left open); xterm.js loads with the first terminal tab.
terminalTool = createTerminalTool({
  doc: document,
  win: window,
  fetch: (...args) => fetch(...args),
  // false while /ws is down: the terminal shows it is reconnecting instead of dropping keys silently.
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
  // A Design tab of another design brought forward makes it the chat's active design (the ask panel's focus chain).
  onFocus: (tid, id) => (chatPage.askPanel ? chatPage.askPanel.focusDesign(tid, id) : Promise.resolve({ ok: false, code: 'NOT_HERE' })) });
toolKinds.register(designKind);
// Test hook: the kinds the tool panel offers (C14: no run kind).
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, { toolKinds: () => toolKinds.list().map((k) => k.kind) });
toolKinds.register(createFilesKind({ doc: document, fetch: (...args) => fetch(...args),
  previewDeps: () => ({ ...artifactViewerDeps(), hljsLoader: diffHljsLoader }) }));
// Changes is parked. To turn it on, import createChangesKind from ui/public/tool-changes.mjs in app.js and register it with toolKinds.
// Register it here as Files is, with renderDiff drawing through renderDiffGrid (diff-pane.mjs), as the live Diff tab does. Unregistered it has no icon, + row, shortcut or tab.
const frameVerdicts = createFrameVerdicts({ fetch: (...args) => fetch(...args), storage: (() => { try { return window.sessionStorage; } catch { return null; } })() });
toolKinds.register(createBrowserKind({ doc: document, win: window, fetch: (...args) => fetch(...args), storage: localStorage,
  services: () => state.actionsRunning || [],
  onServices: (fn) => { runningActionsListeners.add(fn); return () => runningActionsListeners.delete(fn); },
  onPick: (files, o) => toolPickToChat(files, o),
  frameCheck: (url, tab) => frameVerdicts.check(url, { threadId: tab?.scope?.type === 'chat' ? tab.scope.id : null }),
  frameRefused: (origin) => frameVerdicts.refused(origin) }));
const toolModel = createTabModel({ storage: localStorage, onChange: () => toolMirror?.schedule(), knownKind: (k) => !!toolKinds.get(k) });   // a kept tab of a turned-off kind (Changes) is dropped
toolMirror = createTabMirror({ win: window, fetch: (...args) => fetch(...args), model: toolModel });
// The tool panel's Overview (issue 1064): what a run, chat or project shows with no tab selected. Its sections live in
// tool-overview-sources.mjs; each dep is one line here.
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
  openRun: (ref, opts) => chatDeps.openRun(ref, opts),   // a chat's run row: the run cards' opener (the Runs page, C14)
  openInPanel: (o) => chatDeps.openInPanel(o),
  openFiles: (o) => chatDeps.openFiles(o),
  openOutFile: (threadId, path) => openChatFile({ threadId, path, root: 'out' }),
  openDesign: (designId) => { location.hash = `#design/${encodeURIComponent(designId)}`; },   // a design opens as its design chat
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
toolMirror.schedule();   // the first sync: this browser's chat and project tabs as they were left
runningActionsListeners.add(() => toolPanel?.refreshNewPage());
document.body.appendChild(toolPanel.root);
// The project page's header button (.term-opener) toggles the terminal; the chat and run headers hold the icon strip.
document.addEventListener('click', (e) => { if (e.target.closest?.('.term-opener')) toolPanel?.toggleKind('terminal'); });
// An Actions service's Open link (the run's Actions tab, the Overview strip) opens in a Browser tab of the tool panel
// (issue 1064). A modified or middle click keeps the browser's own new tab, and so does a link in a dialog (Create PR's
// Try it first: the panel sits under it), a link to another site, or one whose tab would have nowhere to go.
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a.act-open');
  if (!a || !toolPanel || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (a.closest('.viewer-modal, dialog[open], [aria-modal="true"]')) return;
  const url = a.getAttribute('href');
  if (classifyUrl(url).kind !== 'local') return;   // an Action's openUrl on another site keeps its own tab (most refuse frames)
  const s = (state.actionsRunning || []).find((x) => x.url === url);
  const v = toolPanel.view();
  if (!s && (v.blocked || (!v.side && !v.project))) return;   // its tab would have nowhere to go: the browser's own
  e.preventDefault();
  openServiceInBrowser(s || { url });
});
chatPage.wireLinks();
toolPanel.syncIcons();

/** The tool panel scope of a running Actions instance: its run (a workspace run by its workspace). */
function actionScope(s) {
  if (!s || typeof s.runId !== 'string' || !s.runId) return null;
  return s.workspaceId ? { type: 'run', id: s.runId, workspaceId: s.workspaceId } : { type: 'run', id: s.runId, projectKey: s.member || undefined };
}
/** A service's address in a new Browser tab: in the page's own run, chat or project, else in the service's run. */
function openServiceInBrowser(s) {
  if (!s?.url) return;
  toolPanel?.openKind('browser', { url: s.url }, { scope: actionScope(s) });
}
/** The + page's Suggested rows (issue 1064): the view's running services, recent addresses, and the project's repo on
 *  GitHub (from its sync chip; GitHub refuses frames, so that row opens a window of its own). */
function toolSuggestions(view) {
  const pk = view?.project || view?.side?.projectKey || null;
  const runId = view?.side?.type === 'run' ? view.side.id : null;
  const items = [];
  const mine = (state.actionsRunning || []).filter((s) => s && s.kind === 'service' && s.url && (s.runId === runId || (!!pk && s.member === pk)));
  for (const s of mine.slice(0, 5)) {
    items.push({ label: withPort(s.label || s.actionId, s), detail: s.runTitle || s.url, icon: 'globe', open: () => openServiceInBrowser(s) });
  }
  const shown = new Set(mine.slice(0, 5).map((s) => classifyUrl(s.url).url || s.url));   // recent addresses are stored normalised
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

// Import… (#421) — the saved list's header button. Parses the file in the
// browser (so a non-JSON file says so without a round trip) and hands the object
// to POST /api/workflows/import-json; the outcome lands on the list's message
// line, like a refused delete. On success the imported row's domain tab is
// selected and the row carries a NEW pill until reload.
// D18: a shared workflow can carry commands that run with worca's privileges on
// its first run. The dry run lists them; the user sees every value once, in a
// monospace block, before anything is saved. The composer's own Save never asks.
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
    // Every way out settles the promise ONCE: the two buttons, and the shell's own dismissal (Close, Escape).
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
