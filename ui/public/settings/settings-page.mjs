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

const projectsRootFallback = (data) => data.projectsRootDefault || data.default || '';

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
export function paintMemoryModelLink(data) {
  const line = document.querySelector('.mem-model-link');
  const a = line?.querySelector('a');
  if (!a) return;
  const named = data && typeof data.runEngine === 'string' ? data.runEngine : '';
  const engine = MODEL_ENGINE_NAMES.includes(named) ? named : 'claude';
  const hasJob = (HELPER_JOBS[engine] || []).some((j) => j.key === 'memoryDefrag');
  const lead = hasJob ? 'a helper job' : `the ${ROLE_LABELS[roleOf('memoryDefrag')]} role`;
  a.setAttribute('href', hasJob ? `#models/jobs/helpers/${engine}` : `#models/jobs/roles/${engine}`);
  a.textContent = hasJob ? 'Models › Jobs › Helper jobs' : 'Models › Jobs › Roles';
  line.replaceChildren(`The model every Memory defragment run uses is ${lead}: `, a, '.');
}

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
  const life = new window.AbortController();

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
  let wsScanData = {};
  let wsScanEngineTouched = false;
  let wsScanListEmpty = false;

  function paintSettings(data) {
    el.settingsRoot.value = data.root || '';
    el.settingsRoot.placeholder = data.default || '';
    if (el.settingsProjectsRoot) {
      el.settingsProjectsRoot.value = data.projectsRoot || '';
      el.settingsProjectsRoot.placeholder = projectsRootFallback(data);
    }
    settingsCardPainted('settingsSave');
  }

  function paintAbout(info) {
    if (!info) return;
    if (el.aboutVersion && info.version) {
      el.aboutVersion.textContent = info.version;
      if (typeof info.releaseUrl === 'string' && info.releaseUrl) el.aboutVersion.href = info.releaseUrl;
    }
    if (el.aboutRepoLink && typeof info.repoUrl === 'string' && info.repoUrl) {
      el.aboutRepoLink.href = info.repoUrl;
      el.aboutRepoLink.textContent = info.repoUrl.replace(/^https?:\/\//, '');
    }
    paintAboutInto(document, info);
  }

  function setSettingsLoadMsg(text) {
    const n = document.getElementById('settingsLoadMsg');
    if (!n) return;
    n.textContent = text ? `Could not load settings: ${text}` : '';
    n.hidden = !text;
    if (currentView() !== 'models') return;
    if (text) reportStatus(el.modelsJobsMsg, 'form-msg', `Could not load settings: ${text}`, 'err-inline');
    else if (el.modelsJobsMsg && el.modelsJobsMsg.textContent.startsWith('Could not load settings: ')) reportStatus(el.modelsJobsMsg, 'form-msg', '');
  }

  function paintUnlessEdited(saveId, paint, whenEdited = null) {
    const stillClean = () => !settingsCardDirty(saveId)?.isDirty();
    if (!stillClean()) return whenEdited?.();
    return paint(stillClean);
  }

  function applySharedSettings(data) {
    paintTheme(data.theme);
    paintScreensaver(data.screensaver);
    deps.levelCtl.confirm(data.uiLevel);
    setWorcaBox(data.box);
    void refreshVersionStatus();
    setChatSummariesPref(data.chat);
    paintMemoryModelLink(data);
    setPreviewPortGate(data);
    paintKeepAwakeRow(data.keepAwake !== false);
    setChatLinksPref(data.chatLinksInPanel);
    syncRunEngine(data);
    refreshBudget();
  }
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
      const catalog = fetchTitleModelCatalog();
      paintAbout(data.app);
      void loadSecurityStatus(document.getElementById('securityStatusBody'));
      void loadSecretVaultCard(document, { confirm: confirmModal });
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
      paintTeamCapsReadout();
      paintUnlessEdited('chatSettingsSave', (stillClean) => paintChatSettings(data.chat, stillClean));
      paintCredentials();
      void paintExtensionInstall();
      void paintExtensionPairings();
      loadAskHistory();
      setSettingsLoadMsg(data.settingsProblem || '');
    } catch (e) { setSettingsLoadMsg(e.message); }
  }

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
  function paintWsScanNote(note) {
    const model = document.getElementById('wsScanModel')?.value || '';
    const stale = !!model && wsScanCatalog.length > 0 && !wsScanCatalog.some((m) => m && m.id === model);
    setHintMsg('wsScanModelsNote', stale ? `Model "${model}" is no longer in the catalog. Scans fall back to the default.` : note, stale ? 'warn' : (wsScanListEmpty ? 'warn' : ''));
  }
  function readWorkspaceScanModels() {
    if (!wsScanCatalog.length) { cardAlert(document.getElementById('ws-scan-models-card'), MODEL_LIST_GONE); return null; }
    const read = readScanModelPickers(deps.WS_SCAN_SETTINGS_IDS);
    if (wsScanListEmpty) { setHintMsg('wsScanModelsNote', scanNoteText({ engine: read.engine, listEmpty: true }), 'warn'); return null; }
    const sel = document.getElementById('wsScanModel');
    const opt = sel && sel.options[sel.selectedIndex];
    if (opt && opt.disabled) { fieldError(sel, MODEL_GONE_TEXT); return null; }
    return { workspaceScan: scanPickToSend({ read, engineTouched: wsScanEngineTouched, storedPick: wsScanData.workspaceScan }) };
  }
  const settingsPanes = $$('[data-view="settings"] .settings-pane');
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
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    paintSettingsSub(tab);
    paintSettingsHead(tab);
    const strip = el.settingsTabs, onTab = strip?.querySelector('button.on');
    if (onTab && strip.scrollWidth > strip.clientWidth) strip.scrollLeft = onTab.offsetLeft - (strip.clientWidth - onTab.offsetWidth) / 2;
    markSettingsStrip();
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
  function markSettingsStrip() {
    const strip = el.settingsTabs;
    if (!strip) return;
    const max = strip.scrollWidth - strip.clientWidth;
    strip.dataset.more = [strip.scrollLeft > 1 ? 'left' : '', strip.scrollLeft < max - 1 ? 'right' : ''].filter(Boolean).join(' ');
  }
  function syncSettingsSubKeep(card) {
    const a = card && el.settingsTabs?.querySelector(`.settings-sub a[data-card="${card.id}"]`);
    if (!a) return;
    if (card.dataset.levelKeep) a.dataset.levelKeep = card.dataset.levelKeep; else delete a.dataset.levelKeep;
    markSettingsSub();
  }

  function wire() {
    mountSettingsCard({ card: 'root-settings-card', save: 'settingsSave', reset: 'settingsReset',
      read: () => ({ root: settingsFieldValue(el.settingsRoot), projectsRoot: settingsFieldValue(el.settingsProjectsRoot) }),
      clear: () => ({ root: '', projectsRoot: '' }), paint: paintSettings, saved: () => void loadProjects(), appliesWhen: 'New runs use these folders.' });

    mountAlertsCard({ doc: document, alerts: deps.alerts });

    awayCard.wire();

    tagsCard.wire();

    smartNamingCard.wire();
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
          else if (data && data.status === 'canceled') {}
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
    el.settingsTabs?.closest('.main')?.addEventListener('scroll', () => { if (router.currentShownView === 'settings') markSettingsSub(); }, { passive: true });
    for (const ev of ['worca:level', 'worca:flags', 'worca:git']) document.addEventListener(ev, () => { markSettingsStrip(); markSettingsSub(); }, { signal: life.signal });
  }

  function destroy() {
    life.abort();
    smartNamingCard.destroy();
  }

  return {
    paintExecEnvCardSelection, onChannelStatus, paintBudgetReadout, awayCard, loadSharedSettings, loadSettings,
    showSettingsTab, wire, load: loadSettings, show: showSettingsTab, destroy,
  };
}
