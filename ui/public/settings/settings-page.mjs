// ui/public/settings/settings-page.mjs — the Settings page: what GET /api/settings says, painted into every card, the pane heads and
// the links to the open tab's cards. The cards themselves are in the modules beside it.
import { ROLE_LABELS, roleOf } from '../../../src/shared/model-roles.mjs';
import { HELPER_JOBS } from '../../../src/shared/model-jobs.mjs';
import { mountAlertsCard } from '../alerts.mjs';
import { jsonFetch, jsonResult } from '../http.mjs';
import { paintAskMcpBlock } from '../mcp-view.mjs';
import { cardAlert, fieldError } from '../feedback.mjs';
import { scanEngineShown, scanNoteText, scanPickToSend } from '../scan-engine-picks.mjs';
import { setWorcaBox } from '../worca-box.mjs';
import { loadSecurityStatus } from '../security-status-view.mjs';
import { renderCredentials } from '../credentials-view.mjs';
import { fetchJson as proxyFetchJson, mountNetworkProxyCard } from '../settings-network-proxy.mjs';
import { paintSetupSummary } from '../setup-assistant/summary.mjs';
import { MODEL_ENGINE_NAMES } from '../../../src/shared/engine-switch.mjs';
import { paintAboutInto } from '../about-links.mjs';
import { loadSecretVaultCard } from './secret-vault-card.mjs';
import { keepVisible } from '../ui-level.mjs';
import { SETTING_ENTRIES } from '../settings-index.mjs';
import { parseSettingsParam, SETTINGS_FORM_TABS } from '../router.mjs';
import { createToolCards } from './tool-cards.mjs';
import { createAskCards, loadAskHistory } from './ask-cards.mjs';
import { createRunCards } from './run-cards.mjs';
import { createSmartNamingCard } from './smart-naming-card.mjs';
import { createTagsCard } from './tags-card.mjs';
import { createAwayCard } from './away-card.mjs';
import { createSettingsCards, setHintMsg } from './cards.mjs';
import { fetchTitleModelCatalog, MODEL_GONE_TEXT, MODEL_LIST_GONE } from '../models/model-lists.mjs';
import { $$, mcpApi, reportStatus } from '../page-util.mjs';
import { markFound } from '../shell/jump-to.mjs';

// `default` is the pre-projectsRoot payload's only default; keep it as the
// fallback so an older/partial response still fills the placeholder.
const projectsRootFallback = (data) => data.projectsRootDefault || data.default || '';

// ── Chat notifications card ────────────────

// Settings › My credentials (credential broker, docs/credential-broker.md): the card
// stays hidden unless worca runs with a broker. Status only; keys live on the key page.
async function paintCredentials() {
  const card = document.getElementById('credentials-card');
  const host = document.getElementById('credentialsHost');
  if (!card || !host) return;
  const { data } = await jsonResult('GET', '/api/credentials');
  card.hidden = data.enabled !== true;
  if (card.hidden) return;
  host.replaceChildren(renderCredentials(data));
}

const settingsFieldValue = (node) => (node && node.value ? node.value.trim() : '');
/** Settings › Memory's link to the Defragment model. A defragment run takes its run engine's own "Memory defragment"
 *  job (orchestrator.mjs defragSlotPair): the line names that harness's Helper jobs when it has the job. A harness
 *  without it (Cursor, Copilot…) has an empty slot (settings-cascade.mjs utilityModelFor), so its run falls to that
 *  harness's own role for the job (model-roles.mjs withRole): the line names that harness's Roles, never Claude's job. */
export function paintMemoryModelLink(data) {
  const line = document.querySelector('.mem-model-link');
  const a = line?.querySelector('a');
  if (!a) return;
  // A name that is no harness (a hand-edited "constructor") reads as the default, Claude Code.
  const named = data && typeof data.runEngine === 'string' ? data.runEngine : '';
  const engine = MODEL_ENGINE_NAMES.includes(named) ? named : 'claude';
  const hasJob = (HELPER_JOBS[engine] || []).some((j) => j.key === 'memoryDefrag');
  const lead = hasJob ? 'a helper job' : `the ${ROLE_LABELS[roleOf('memoryDefrag')]} role`;
  a.setAttribute('href', hasJob ? `#models/jobs/helpers/${engine}` : `#models/jobs/roles/${engine}`);
  a.textContent = hasJob ? 'Models › Jobs › Helper jobs' : 'Models › Jobs › Roles';
  line.replaceChildren(`The model every Memory defragment run uses is ${lead}: `, a, '.');
}

// The open tab's cards as links under it, for the two long tabs only (the left column, wide screens). A link is
// the card's own address and name from settings-index.mjs (what the top bar search shows) and carries the card's
// mode, Labs and git gates, so the same CSS rules hide it with its card.
const SETTINGS_LISTS_CARDS = ['general', 'runs'];
const SETTINGS_CARD_ENTRY = new Map(SETTING_ENTRIES.filter((e) => e.type === 'card').map((e) => [e.id.slice('card:'.length), e]));

export function createSettingsView({ host: el, deps }) {
  const {
    state, currentView, router, paintExecEnvStatus, setPreviewPortGate, setChatSummariesPref, setChatLinksPref,
    confirmModal, refreshBudget, repaintJobs, promptModal, paintAwayMenuRow, paintTheme, paintScreensaver,
    syncRunEngine, refreshVersionStatus, paintKeepAwakeRow, paintExtensionInstall, paintExtensionPairings,
    paintTeamCapsReadout, loadProjects, openSetup, scanModelsFrom, paintScanModelPickers, readScanModelPickers,
    paintScanEffort, wireScanEngineChange, openFolderBrowser, pickFolder, loadPresetsView, loadMemoryTab,
    loadFlagsTab, loadGuardrailsView, paintLevelBanner, loadAutomationsView,
  } = deps;
  const life = new window.AbortController();   // ends with destroy()

  const toolCards = createToolCards({
    deps: {
      settingsCardPainted: (...a) => settingsCardPainted(...a), settingsCardDirty: (...a) => settingsCardDirty(...a), setPreviewPortGate: (...a) => setPreviewPortGate(...a),
      mountSettingsCard: (...a) => mountSettingsCard(...a), paintExecEnvStatus: (...a) => paintExecEnvStatus(...a),
    },
  });
  const { paintActionsSettings, paintE2bSettings, paintExecEnvCardSelection } = toolCards;

  const askCards = createAskCards({
    host: el,
    deps: {
      settingsCardPainted: (...a) => settingsCardPainted(...a), mountSettingsCard: (...a) => mountSettingsCard(...a),
      setChatSummariesPref: (...a) => setChatSummariesPref(...a), confirmModal: (...a) => confirmModal(...a),
      setChatLinksPref: (...a) => setChatLinksPref(...a),
      get marketplacePage() { return deps.marketplacePage; }, get chatLinksPref() { return deps.chatLinksPref; },
    },
  });
  const { paintChatSettings, onChannelStatus, paintAskSettings, paintAskEngine, paintChatLinksSettings } = askCards;

  const runCards = createRunCards({
    host: el,
    deps: {
      settingsCardPainted: (...a) => settingsCardPainted(...a), mountSettingsCard: (...a) => mountSettingsCard(...a),
      refreshBudget: (...a) => refreshBudget(...a),
      get budgetState() { return deps.budgetState; },
    },
  });
  const {
    paintBudgetSettings, paintBudgetReadout, paintScheduleSettings, paintSyncSettings, paintNetworkWaitSettings, paintRunLimitsSettings,
    paintDebugSpawnSettings, paintPrSettings,
  } = runCards;

  const smartNamingCard = createSmartNamingCard({
    deps: {
      settingsCardPainted: (...a) => settingsCardPainted(...a), mountSettingsCard: (...a) => mountSettingsCard(...a),
      repaintJobs: (...a) => repaintJobs(...a),
    },
  });
  const { paintSmartNamingSettings } = smartNamingCard;

  const tagsCard = createTagsCard({
    deps: {
      settingsCardPainted: (...a) => settingsCardPainted(...a), confirmModal: (...a) => confirmModal(...a), promptModal: (...a) => promptModal(...a),
      mountSettingsCard: (...a) => mountSettingsCard(...a),
      get allTagDimsCache() { return deps.allTagDimsCache; }, set allTagDimsCache(v) { deps.allTagDimsCache = v; },
    },
  });
  const { paintTagDimsSettings, loadLabelsSection, loadTagsTeam } = tagsCard;

  const awayCard = createAwayCard({
    deps: {
      state,
      settingsCardPainted: (...a) => settingsCardPainted(...a), paintAwayMenuRow: (...a) => paintAwayMenuRow(...a),
      settingsCardDirty: (...a) => settingsCardDirty(...a),
    },
  });
  const { paintNightSettings } = awayCard;

  const settingsCards = createSettingsCards();
  const { settingsCardDirty, settingsCardPainted, mountSettingsCard } = settingsCards;
  let wsScanCatalog = [];
  // Settings › Runs › Workspaces: the GET it painted from, whether its engine select was changed since, and whether no
  // catalog model runs on the shown engine (Save then refuses).
  let wsScanData = {};
  let wsScanEngineTouched = false;
  let wsScanListEmpty = false;

  // ---------------------------------------------------------------------------
  // Settings view: the machine-wide Worca root folder + the projects root
  // whose CLAUDE.md / .claude/skills / .mcp.json every pipeline agent sees.
  // ---------------------------------------------------------------------------
  // One contract for both fields: value = the RAW setting (blank when unset),
  // placeholder = what applies while it IS blank. `projectsRootDefault` is that
  // fallback for the projects root — the WORCA_PROJECTS_ROOT override when it is
  // exported, else worca's projects folder (<worcaHome>/projects) — so a blank field really means "use the
  // default", and Save round-trips a blank as a blank instead of persisting a path
  // the user never typed.
  function paintSettings(data) {
    el.settingsRoot.value = data.root || '';
    el.settingsRoot.placeholder = data.default || '';
    if (el.settingsProjectsRoot) {
      el.settingsProjectsRoot.value = data.projectsRoot || '';
      el.settingsProjectsRoot.placeholder = projectsRootFallback(data);
    }
    settingsCardPainted('settingsSave');
  }

  // About card: painted from the `app` block of GET /api/settings. A missing or
  // malformed payload leaves the static markup (including target/rel) untouched.
  function paintAbout(info) {
    if (!info) return;
    if (el.aboutVersion && info.version) {
      el.aboutVersion.textContent = info.version;
      // Links the version to its release tag; a missing/malformed URL leaves the
      // anchor href-less, i.e. plain text.
      if (typeof info.releaseUrl === 'string' && info.releaseUrl) el.aboutVersion.href = info.releaseUrl;
    }
    if (el.aboutRepoLink && typeof info.repoUrl === 'string' && info.repoUrl) {
      el.aboutRepoLink.href = info.repoUrl;
      el.aboutRepoLink.textContent = info.repoUrl.replace(/^https?:\/\//, '');
    }
    // The two feedback anchors. Left alone when the server sends no bugsUrl,
    // so the static hrefs in index.html keep working.
    paintAboutInto(document, info);
  }

  // A failed Settings GET is shown above the tabs, at every UI level.
  function setSettingsLoadMsg(text) {
    const n = document.getElementById('settingsLoadMsg');
    if (!n) return;
    n.textContent = text ? `Could not load settings: ${text}` : '';
    n.hidden = !text;
    // The Models page loads the same payload but sits outside
    // Settings, so the line above is not on screen there: say it on the Jobs tab's own line, and take it
    // back once a load works (only that message: anything else on the line stays).
    if (currentView() !== 'models') return;
    if (text) reportStatus(el.modelsJobsMsg, 'form-msg', `Could not load settings: ${text}`, 'err-inline');
    else if (el.modelsJobsMsg && el.modelsJobsMsg.textContent.startsWith('Could not load settings: ')) reportStatus(el.modelsJobsMsg, 'form-msg', '');
  }

  // A card with unsaved edits is left as it is (the Away card's rule): a settings-changed from another
  // card, tab or the CLI must not redraw it from stored values or mark it clean. Only the load path
  // asks: a card's own save repaints through postSettingsCard's `paint`, while its tracker is still dirty.
  // `whenEdited` refreshes what the page reads from the stored values outside the card's own fields.
  // A paint that awaits before it writes gets `stillClean` and asks again after the await: the person may
  // have typed in the card meanwhile.
  function paintUnlessEdited(saveId, paint, whenEdited = null) {
    const stillClean = () => !settingsCardDirty(saveId)?.isDirty();
    if (!stillClean()) return whenEdited?.();
    return paint(stillClean);
  }

  /** The settings whose effect shows outside the Settings cards: the theme, the interface mode, the sidebar and the
   *  account menu, the chat, the spend. One home for them: loadSettings applies them with its cards, and a save in
   *  another tab applies only these while neither Settings nor Models is open. Away mode is not here: a settings-changed
   *  frame repaints its row through refreshAwayBodies. */
  function applySharedSettings(data) {
    paintTheme(data.theme);
    paintScreensaver(data.screensaver);
    deps.levelCtl.confirm(data.uiLevel);
    setWorcaBox(data.box);
    void refreshVersionStatus();       // the sidebar's update mark
    setChatSummariesPref(data.chat);
    paintMemoryModelLink(data);        // on Settings › Memory, a tab that loads no settings when it opens
    setPreviewPortGate(data);
    paintKeepAwakeRow(data.keepAwake !== false);
    setChatLinksPref(data.chatLinksInPanel);
    syncRunEngine(data);
    refreshBudget();
  }
  /** A failed read changes nothing here: the next save, or opening Settings, reads again. */
  async function loadSharedSettings() {
    const { ok, data } = await jsonResult('GET', '/api/settings');
    if (ok) applySharedSettings(data);
  }

  async function loadSettings() {
    if (!el.settingsRoot) return;
    try {
      const data = await jsonFetch('GET', '/api/settings');
      paintUnlessEdited('settingsSave', () => paintSettings(data));
      applySharedSettings(data);
      const catalog = fetchTitleModelCatalog();   // one read for both model pickers below (Away mode, workspace scan)
      paintAbout(data.app);
      void loadSecurityStatus(document.getElementById('securityStatusBody'));   // Settings › General › Security
      void loadSecretVaultCard(document, { confirm: confirmModal });   // Settings › General › Secret vault
      // Settings › General › Setup assistant: its four reads only while Settings is on screen (loadSettings also runs on the
      // Models page, and there a save made in another tab reads the cards again).
      if (currentView() === 'settings') void paintSetupSummary(document, document.getElementById('setupSummary'), proxyFetchJson);
      if (el.aboutUpdateCheck) el.aboutUpdateCheck.checked = data.updateCheck !== false;
      paintUnlessEdited('budgetSave', () => paintBudgetSettings(data));
      paintUnlessEdited('askLimitsSave', () => paintAskSettings(data), () => void paintAskEngine(data));
      paintUnlessEdited('schedDefaultsSave', () => paintScheduleSettings(data));
      paintUnlessEdited('tagDimsSave', () => paintTagDimsSettings(data));
      paintNightSettings(data, catalog);
      paintUnlessEdited('syncDefaultsSave', () => paintSyncSettings(data));
      paintUnlessEdited('networkWaitSave', () => paintNetworkWaitSettings(data));
      paintUnlessEdited('runLimitsSave', () => paintRunLimitsSettings(data));
      paintUnlessEdited('smartNamingSave', () => paintSmartNamingSettings(data));
      paintUnlessEdited('act-save', () => paintActionsSettings(data));
      paintUnlessEdited('e2b-settings-save', () => paintE2bSettings(data));
      paintUnlessEdited('debugSpawnSave', () => paintDebugSpawnSettings(data));
      paintUnlessEdited('prSettingsSave', () => paintPrSettings(data));
      paintChatLinksSettings(data);
      await paintUnlessEdited('wsScanModelsSave', (stillClean) => paintWorkspaceScanModelsSettings(data, stillClean, catalog));
      paintBudgetReadout();
      paintTeamCapsReadout();                 // team policy: each home's caps, read-only
      paintUnlessEdited('chatSettingsSave', (stillClean) => paintChatSettings(data.chat, stillClean));
      paintCredentials();
      void paintExtensionInstall();
      void paintExtensionPairings();
      loadAskHistory();
      setSettingsLoadMsg(data.settingsProblem || '');   // the page painted defaults: the file is there and cannot be read
    } catch (e) { setSettingsLoadMsg(e.message); }
  }

  // ---- Settings › Runs › Workspaces: the models every scan starts with. Create workspace
  // can change them for one scan; Re-scan uses them. `catalog` is loadSettings' one read of the model list; the
  // card's own Save repaints with `data` alone, so the list is asked for here then.
  async function paintWorkspaceScanModelsSettings(data, stillClean = () => true, catalog = null) {
    if (!document.getElementById('wsScanModel')) return;
    wsScanCatalog = await (catalog || fetchTitleModelCatalog());
    if (!stillClean()) return;
    wsScanData = data || {};
    wsScanEngineTouched = false;
    const pick = scanModelsFrom(data);
    const engine = scanEngineShown({ pick: data && data.workspaceScan, runEngine: data && data.runEngine });
    const painted = paintScanModelPickers(deps.WS_SCAN_SETTINGS_IDS, pick, wsScanCatalog, { engine, data: wsScanData, writeNote: false });
    wsScanListEmpty = painted.listEmpty;
    syncSettingsSubKeep(keepVisible(document.getElementById('ws-scan-models-card'), !!(data && data.workspaceScan)));
    paintWsScanNote(painted.note);
    settingsCardPainted('wsScanModelsSave');
  }
  /** The card's one note line, written after the stale check: a scan model the catalog lacks wins over the engine note.
   *  An EMPTY catalog is a failed GET, not an empty catalog: it condemns nothing (the Auto card's rule). */
  function paintWsScanNote(note) {
    const model = document.getElementById('wsScanModel')?.value || '';
    const stale = !!model && wsScanCatalog.length > 0 && !wsScanCatalog.some((m) => m && m.id === model);
    setHintMsg('wsScanModelsNote', stale ? `Model "${model}" is no longer in the catalog. Scans fall back to the default.` : note, stale ? 'warn' : (wsScanListEmpty ? 'warn' : ''));
  }
  function readWorkspaceScanModels() {
    if (!wsScanCatalog.length) { cardAlert(document.getElementById('ws-scan-models-card'), MODEL_LIST_GONE); return null; }
    const read = readScanModelPickers(deps.WS_SCAN_SETTINGS_IDS);
    // No catalog model runs on the picked engine: the note says so, nothing is saved.
    if (wsScanListEmpty) { setHintMsg('wsScanModelsNote', scanNoteText({ engine: read.engine, listEmpty: true }), 'warn'); return null; }
    const sel = document.getElementById('wsScanModel');
    const opt = sel && sel.options[sel.selectedIndex];
    if (opt && opt.disabled) { fieldError(sel, MODEL_GONE_TEXT); return null; }
    return { workspaceScan: scanPickToSend({ read, engineTouched: wsScanEngineTouched, storedPick: wsScanData.workspaceScan }) };
  }
  const settingsPanes = $$('[data-view="settings"] .settings-pane');
  // Paint one Settings tab and run its loader. Called from showView ONLY, so every
  // entry point (tab click, hash, deep link, legacy redirect, boot, a direct
  // showView call such as addModelOn) goes through exactly one render.
  // `param` is already canonical: '' | '<tab>' | 'guardrails/<id>'.
  // The open pane's head: its tab's icon and name, at the top of the pane (sticky on a wide screen, where the column
  // scrolls out of reach of the name). Made once per pane from the tab button, so a renamed tab or icon follows.
  function paintSettingsHead(tab) {
    const pane = settingsPanes.find((p) => p.dataset.tab === tab);
    const b = el.settingsTabs?.querySelector(`button[data-tab="${tab}"]`);
    if (!pane || !b || pane.querySelector(':scope > .settings-pane-head')) return;
    const head = document.createElement('div');
    head.className = 'settings-pane-head';
    const svg = b.querySelector('svg')?.cloneNode(true);
    const h = document.createElement('h1');
    h.className = 'settings-pane-title';
    h.textContent = [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() || b.textContent.trim();
    if (svg) head.append(svg);
    head.append(h);
    pane.prepend(head);
  }
  function showSettingsTab(param = '') {
    const [tab, sub] = parseSettingsParam(param);
    router.currentSettingsTab = tab;
    settingsPanes.forEach((p) => p.classList.toggle('hidden', p.dataset.tab !== tab));
    if (el.settingsTabs) {
      for (const b of el.settingsTabs.querySelectorAll('button[data-tab]')) {
        const on = b.dataset.tab === tab;
        b.classList.toggle('on', on);                      // .seg's selected class
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    paintSettingsSub(tab);
    paintSettingsHead(tab);
    // A narrow screen scrolls the strip sideways: keep the open tab in sight (centred, the page itself does not move).
    const strip = el.settingsTabs, onTab = strip?.querySelector('button.on');
    if (onTab && strip.scrollWidth > strip.clientWidth) strip.scrollLeft = onTab.offsetLeft - (strip.clientWidth - onTab.offsetWidth) / 2;
    markSettingsStrip();
    // Same contract the per-view loaders had: a tab that is never opened costs no
    // request, and re-entry refetches (which is what lets grvExitWizard's
    // '#settings/guardrails/<id>' -> '#settings/guardrails' hop reset the wizard).
    paintLevelBanner();
    if (SETTINGS_FORM_TABS.includes(tab)) {
      markFound(() => linkedCard(tab, sub), { field: (card) => card.querySelector('input, select, textarea'), ready: loadSettings() });
    }
    if (tab === 'tags') { void loadTagsTeam(); void loadLabelsSection(); }
    if (tab === 'presets') void loadPresetsView();
    if (tab === 'automations') void loadAutomationsView();
    if (tab === 'ask') void paintAskMcpBlock(document.getElementById('ask-mcp-host'), { api: mcpApi });
    if (tab === 'guardrails') loadGuardrailsView(sub);
    if (tab === 'memory') loadMemoryTab(sub);
    if (tab === 'experimental') loadFlagsTab(sub);
  }
  // The card a link names ('#settings/runs/actions', a top bar search pick '#settings/general/appearance-card'):
  // `<sub>-settings-card`, else the card whose id IS `sub`. Any other sub names none.
  function linkedCard(tab, sub) {
    const card = sub ? (document.getElementById(`${sub}-settings-card`) || document.getElementById(sub)) : null;
    return card && settingsPanes.find((p) => p.dataset.tab === tab)?.contains(card) ? card : null;
  }
  function paintSettingsSub(tab) {
    if (!el.settingsTabs) return;
    el.settingsTabs.querySelector('.settings-sub')?.remove();
    const pane = SETTINGS_LISTS_CARDS.includes(tab) && settingsPanes.find((p) => p.dataset.tab === tab);
    if (!pane) return;
    const sub = document.createElement('div');
    sub.className = 'settings-sub';
    for (const card of pane.querySelectorAll(':scope > .settings-card')) {
      const entry = SETTINGS_CARD_ENTRY.get(card.id);
      if (!entry) continue;
      const a = document.createElement('a');
      a.href = entry.href;
      a.textContent = a.title = entry.title;
      a.dataset.card = card.id;
      for (const k of ['minLevel', 'levelKeep', 'flag', 'needsGit']) if (k in card.dataset) a.dataset[k] = card.dataset[k];
      sub.append(a);
    }
    el.settingsTabs.querySelector(`button[data-tab="${tab}"]`).after(sub);
    markSettingsSub();
  }
  // Which card is on screen. Colour only; nothing scrolls. By position: the last card whose top passed the upper part
  // of the page; at the end of the page the last card, which is too short to get that high. The card in the address
  // wins while all of it is on screen, so a short card near the end is the one marked after its link is picked.
  function markSettingsSub() {
    const links = [...(el.settingsTabs?.querySelectorAll('.settings-sub a') || [])].filter((a) => a.getClientRects().length);
    if (!links.length) return;
    const box = el.settingsTabs.closest('.main');
    const atEnd = !!box && box.scrollTop > 0 && box.scrollTop >= box.scrollHeight - box.clientHeight - 1;
    let cur = null;
    for (const a of links) {
      const card = document.getElementById(a.dataset.card);
      if (!card || !card.getClientRects().length) continue;
      const r = card.getBoundingClientRect();
      if (a.getAttribute('href') === location.hash && r.top >= 0 && r.bottom <= window.innerHeight) { cur = a; break; }
      if (!cur || atEnd || r.top < 220) cur = a;
    }
    for (const a of el.settingsTabs.querySelectorAll('.settings-sub a')) { if (a === cur) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); }
  }
  // Which sides of the narrow strip hide more tabs ('' | 'left' | 'right' | 'left right'): the CSS fades that edge.
  function markSettingsStrip() {
    const strip = el.settingsTabs;
    if (!strip) return;
    const max = strip.scrollWidth - strip.clientWidth;
    strip.dataset.more = [strip.scrollLeft > 1 ? 'left' : '', strip.scrollLeft < max - 1 ? 'right' : ''].filter(Boolean).join(' ');
  }
  // A card kept on screen below its mode (keepVisible) keeps its link too: call this after the card's marker changes.
  function syncSettingsSubKeep(card) {
    const a = card && el.settingsTabs?.querySelector(`.settings-sub a[data-card="${card.id}"]`);
    if (!a) return;
    if (card.dataset.levelKeep) a.dataset.levelKeep = card.dataset.levelKeep; else delete a.dataset.levelKeep;
    markSettingsSub();
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    // Both keys are sent; the route writes only the keys present in the body, and an explicitly empty one resets that key to
    // its default (POST /api/settings). The root relocates the project registry + workflows: reload the projects so the UI
    // reflects what's available under the new root.
    mountSettingsCard({ card: 'root-settings-card', save: 'settingsSave', reset: 'settingsReset',
      read: () => ({ root: settingsFieldValue(el.settingsRoot), projectsRoot: settingsFieldValue(el.settingsProjectsRoot) }),
      clear: () => ({ root: '', projectsRoot: '' }), paint: paintSettings, saved: () => void loadProjects(), appliesWhen: 'New runs use these folders.' });

    // ---- Alerts (Settings › General) ----
    // This browser's choices (localStorage, no server round trip): painted at boot, and the
    // permission prompt is raised only by the switch's own click.
    mountAlertsCard({ doc: document, alerts: deps.alerts });

    awayCard.wire();

    tagsCard.wire();

    smartNamingCard.wire();
    // Settings › Network proxy (networkProxy.enabled; Simple level, no flag).
    mountNetworkProxyCard({ onOpenSetup: (step) => openSetup({ entry: 'fix', step }) });

    runCards.wire();

    askCards.wire();
    document.getElementById('wsScanModel')?.addEventListener('change', () => {
      paintScanEffort(deps.WS_SCAN_SETTINGS_IDS, document.getElementById('wsScanEffort')?.value || '', wsScanCatalog, document.getElementById('wsScanEngine')?.value || 'claude');
    });
    wireScanEngineChange(deps.WS_SCAN_SETTINGS_IDS, {
      catalog: () => wsScanCatalog, data: () => wsScanData, touched: () => { wsScanEngineTouched = true; }, writeNote: false,
      after: (painted) => { wsScanListEmpty = painted.listEmpty; paintWsScanNote(painted.note); },
    });
    mountSettingsCard({ card: 'ws-scan-models-card', save: 'wsScanModelsSave', reset: 'wsScanModelsReset',
      read: readWorkspaceScanModels, clear: () => ({ workspaceScan: null }), paint: paintWorkspaceScanModelsSettings, appliesWhen: 'Applies to the next scan.' });

    // Browse… for the projects root: native OS dialog, in-app modal fallback —
    // the same two endpoints the add-project Browse button uses (pickFolder, then openFolderBrowser).
    if (el.settingsProjectsRootBrowse) {
      el.settingsProjectsRootBrowse.addEventListener('click', async () => {
        el.settingsProjectsRootBrowse.disabled = true;
        const card = document.getElementById('root-settings-card');
        cardAlert(card, null);
        // Why: Setting .value fires no input event: without the refresh, Save stays greyed out after a pick.
        const use = (p) => { el.settingsProjectsRoot.value = p; settingsCardDirty('settingsSave')?.refresh(); };
        try {
          const data = await pickFolder();
          if (data && data.status === 'picked' && data.path) use(data.path);
          else if (data && data.status === 'canceled') { /* user dismissed the dialog */ }
          else if (data && data.status === 'busy') cardAlert(card, { tone: 'warn', title: 'A folder dialog is already open', detail: 'Finish or cancel it first.' });
          else await openFolderBrowser(settingsFieldValue(el.settingsProjectsRoot), use);
        } finally {
          el.settingsProjectsRootBrowse.disabled = false;
        }
      });
    }

    toolCards.wire();
    el.settingsTabs?.addEventListener('scroll', markSettingsStrip, { passive: true });
    window.addEventListener('resize', markSettingsStrip, { signal: life.signal });
    // The page's own scroll only (a list scrolling inside a pane measures nothing).
    el.settingsTabs?.closest('.main')?.addEventListener('scroll', () => { if (router.currentShownView === 'settings') markSettingsSub(); }, { passive: true });
    // A mode, Labs or git change shows or hides tabs and cards by CSS: redo the strip's hints and the card mark.
    for (const ev of ['worca:level', 'worca:flags', 'worca:git']) document.addEventListener(ev, () => { markSettingsStrip(); markSettingsSub(); }, { signal: life.signal });
  }

  /** Stop what outlives the page: its listeners on the window and the document. */
  function destroy() {
    life.abort();
    smartNamingCard.destroy();
  }

  return {
    paintExecEnvCardSelection, onChannelStatus, paintBudgetReadout, awayCard, loadSharedSettings, loadSettings,
    showSettingsTab, wire, load: loadSettings, show: showSettingsTab, destroy,
  };
}
