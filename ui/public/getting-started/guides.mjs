import { h } from '../dom.mjs';
import { jsonResult, refusalText } from '../http.mjs';
import { DEFAULT_WORKFLOW_ID, capabilitiesOf } from '../../../src/shared/workflow-capabilities.mjs';
import { claudeCheckedWhere } from '../../../src/shared/claude-sign-in.mjs';
import { paintSetupDocsLink, renderEngineSetup, setupCheckedLine, setupStatusLine, setupTitle } from '../engine-setup.mjs';
import { engineSetup } from '../../../src/shared/engine-setup.mjs';
import { notify } from '../feedback.mjs';
import { guardModal } from '../modal-guard.mjs';
import {
  allStepsDone, bindWelcome, doneCount, GETTING_STARTED_STEPS, gsPillText, renderGettingStarted, renderGettingStartedPill,
} from '../getting-started.mjs';
import { createGuideSpot } from '../guide-spot.mjs';
import { fetchJson as proxyFetchJson } from '../settings-network-proxy.mjs';
import { openSetupAssistant, TEAM_SEEN_KEY, teamNotice } from '../setup-assistant/guide.mjs';
import { paintSetupSummary } from '../setup-assistant/summary.mjs';
import { folderKeys, folderLabel } from '../workflows/library.mjs';
import { currentLevel, LEVEL_INFO, levelAtLeast, minLevelFor, UI_LEVELS } from '../ui-level.mjs';
import { reportStatus } from '../page-util.mjs';

function gsShelfHost() { return document.getElementById('getting-started-host'); }

const ROLE_DEFAULTS_NOTICE = "Steps with no model now run on Worca's defaults (Opus 5.5 / Sonnet 5.5 / Haiku 5.5) instead of Claude Code's own default. Pick your own on the Models page, or choose 'Let Claude Code decide'.";

function setGsSettingsMsg(text, cls) {
  reportStatus(document.getElementById('gsSettingsMsg'), 'hint', text, cls);
}
function closeEngineSetup() { document.getElementById('engine-setup-modal')?.classList.add('hidden'); }
const NAV = (view, text, also = []) => ({
  id: `nav:${view}`, nav: view, views: [view, ...also], text,
  target: [view === 'new' ? '#runs-new' : `.nav button[data-nav="${view}"]`],
});
const NEW_RUN = (text) => [NAV('runs', 'Runs live here.', ['new']), NAV('new', text)];
const noProjectPicked = () => {
  const sel = document.getElementById('projectSelect');
  const targetIsProject = !!document.querySelector('#target-seg [data-target="project"].on');
  return !!(sel && targetIsProject && !sel.hidden && !(sel.value || '').trim());
};
const gsShowing = (target) => (Array.isArray(target) ? target : [target]).some((sel) => {
  const t = document.querySelector(sel);
  return !!t && !t.hidden && !t.closest('[hidden]');
});
const gsHopContains = (hop, node) => (Array.isArray(hop.target) ? hop.target : [hop.target])
  .some((sel) => { const t = document.querySelector(sel); return !!(t && node && t.contains(node)); });
const gsDialogUp = (id) => { const m = document.getElementById(id); return !!(m && !m.classList.contains('hidden')); };
const gsMenuUp = (id) => { const m = document.getElementById(id); return !!(m && !m.hidden); };
function gsRaiseLevelHop(hop) {
  const sels = Array.isArray(hop.target) ? hop.target : [hop.target];
  const dialogUp = gsDialogUp('mode-modal');
  let need = null;
  for (const sel of sels) {
    const t = typeof sel === 'string' ? document.querySelector(sel) : null;
    if (!t) continue;
    const min = minLevelFor(t);
    if (levelAtLeast(min)) {
      return dialogUp ? { target: '#mode-done', mode: 'pointer', text: 'Done. The tour carries on from here.' } : hop;
    }
    if (!need || UI_LEVELS.indexOf(min) < UI_LEVELS.indexOf(need)) need = min;
  }
  if (!need) return hop;
  const label = LEVEL_INFO[need].label;
  if (dialogUp) {
    return { target: `#mode-cards [data-level-choice="${need}"]`, mode: 'pointer', text: `Choose ${label}, then Done.` };
  }
  if (gsMenuUp('lvl-menu')) {
    return { target: `#lvl-menu [data-level-choice="${need}"]`, mode: 'pointer', text: `Choose ${label}.` };
  }
  if (gsMenuUp('acct-menu')) {
    return { target: '#acct-lvl', mode: 'pointer', text: `Open Interface mode and choose ${label}.` };
  }
  return { target: ['#side-acct'],
    text: `This step is part of ${label} mode. Open your account menu to show it.` };
}
const GS_WATCH_EVENTS = ['input', 'change', 'toggle', 'click'];
const gsHopKey = (h) => (h ? `${String(h.target)}|${h.text}|${h.next ? 1 : 0}` : '');
function gsScrollTop() {
  const main = document.querySelector('.main');
  if (main) main.scrollTop = 0;
}

export function createGuides({ host: el, deps }) {
  const {
    currentView, localStorage, router, showView, parseHash, state, setMobileNavOpen, isPhoneNav, confirmModal,
  } = deps;

  const gs = { status: null, settled: false, guide: null, spot: null, seq: 0, navigating: false, welcomeShown: false, setupShown: false, refreshTimer: 0, poll: 0, startedRunId: "" };
  let gsPillHost = null;
  let gsWelcomeUnbind = null;
  let setupDialog = null;
  async function finishSetup() {
    if (!(await setOnboardingPrefs({ setupFinished: true }))) return null;
    await loadOnboarding({ recheck: true });
    return { missing: gs.status && gs.status.providerSignedIn === false ? ['provider'] : [] };
  }
  function openSetup({ entry = 'rerun', step = 'welcome', team = null, teamHash = null, teamLabel = null } = {}) {
    if (setupDialog) { setupDialog.goTo(step); return; }
    setMobileNavOpen(false);
    const deps = { finishSetup };
    setupDialog = openSetupAssistant({ doc: document, entry, step, team, teamLabel, deps, onClose: (how, { applied = false, next, readyShown = false, finishing = false } = {}) => {
      setupDialog = null;
      if (applied && currentView() === 'settings') void paintSetupSummary(document, document.getElementById('setupSummary'), proxyFetchJson);
      if (next) location.hash = next;
      if (entry === 'first') {
        if (readyShown || finishing) { gs.welcomeShown = true; void setOnboardingPrefs({ welcomeSeen: true }); }
        else showWelcome();
      }
      else if (entry === 'rerun' && how === 'done' && applied) showWelcome({ force: true });
      else if (entry === 'team' && how === 'done' && team && teamHash) { markTeamSeen(team, teamHash); void paintTeamNotice(); }
    } });
  }

  function readTeamSeen() { try { const v = JSON.parse(localStorage.getItem(TEAM_SEEN_KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } }
  function markTeamSeen(home, hash) {
    try { localStorage.setItem(TEAM_SEEN_KEY, JSON.stringify({ ...readTeamSeen(), [home]: hash })); } catch {}
  }
  let teamNoticeNow = null;
  async function paintTeamNotice() {
    const btnEl = document.getElementById('acct-team-setup'); if (!btnEl) return;
    const { ok, data } = await jsonResult('GET', '/api/setup/team?homes=1');
    teamNoticeNow = ok ? teamNotice(data.homes, readTeamSeen()) : null;
    btnEl.hidden = !teamNoticeNow;
    if (teamNoticeNow) btnEl.querySelector('.mi-lbl').textContent = teamNoticeNow.label;
    if (deps.acctFly.isOpen()) deps.acctFly.reposition();
  }
  function gsEnsurePillHost() {
    if (gsPillHost && gsPillHost.isConnected) return gsPillHost;
    const nav = document.querySelector('.nav');
    if (!nav) return null;
    gsPillHost = document.createElement('div');
    gsPillHost.className = 'gs-pill-host';
    gsPillHost.hidden = true;
    nav.prepend(gsPillHost);
    return gsPillHost;
  }

  async function loadOnboarding({ recheck = false } = {}) {
    const { ok, status, data } = await jsonResult('GET', recheck ? '/api/onboarding?recheck=1' : '/api/onboarding');
    if (!ok) return { ok: false, error: refusalText(status, data, 'GET') };
    if (!data.steps || typeof data.steps !== 'object') return { ok: true };
    gs.status = data;
    paintOnboarding();
    maybeWelcome();
    void maybeRoleDefaultsNotice();
    return { ok: true };
  }
  async function maybeRoleDefaultsNotice() {
    const s = gs.status;
    if (!s || s.roleDefaultsNoticeSeen === true || s.fresh === true || gs.roleNoticeShown || setupDialog) return;
    const welcome = document.getElementById('welcome-modal');
    if (welcome && !welcome.classList.contains('hidden')) return;
    const { ok, data: settings } = await jsonResult('GET', '/api/settings');
    const defaults = ok && settings.roleDefaults && typeof settings.roleDefaults === 'object' ? settings.roleDefaults : null;
    if (!defaults || gs.roleNoticeShown) return;
    const roles = settings.modelRoles && typeof settings.modelRoles === 'object' ? settings.modelRoles : {};
    const empty = ['claude', 'codex'].some((e) => defaults[e] && Object.keys(defaults[e]).some((r) => {
      const pick = roles[e]?.[r];
      return !(pick && (pick.model || pick.cliDecides === true));
    }));
    if (!empty) return;
    gs.roleNoticeShown = true;
    void setOnboardingPrefs({ roleDefaultsNoticeSeen: true });
    notify({ tone: 'warn', title: 'Steps now run on Worca’s defaults', detail: ROLE_DEFAULTS_NOTICE, key: 'role-defaults',
      action: { label: 'Open Models', run: () => { location.hash = 'models/jobs'; } } });
  }
  function scheduleOnboardingRefresh() {
    clearTimeout(gs.refreshTimer);
    gs.refreshTimer = setTimeout(() => { gs.refreshTimer = 0; loadOnboarding(); }, 250);
  }

  function paintOnboarding() {
    paintShelf();
    const pill = gsEnsurePillHost();
    if (pill) {
      renderGettingStartedPill(pill, gs.status, () => showView('getting-started'));
      pill.querySelector('.gs-pill')?.classList.toggle('active', router.currentShownView === 'getting-started');
    }
    paintGsSettings();
    paintClaudeSetupStatus();
    deps.howItWorks.paintMarks();
  }
  function paintShelf({ entering = false } = {}) {
    const host = gsShelfHost();
    if (!host || !gs.status) return;
    if (router.currentShownView !== 'getting-started') return;
    if (entering) host.replaceChildren();
    const appearing = entering || !host.firstElementChild;
    renderGettingStarted(host, { ...gs.status, hidden: false }, {
      onStep: (id) => (id === 'setup' ? openSetup({ entry: 'first' }) : startGuide(id)),
      onHide: () => setOnboardingPrefs({ hidden: !gs.status.hidden }),
      hideLabel: gs.status.hidden ? 'Show in sidebar' : 'Hide from sidebar',
      animate: appearing,
      level: currentLevel(),
    });
  }

  async function setOnboardingPrefs(patch) {
    const { ok, status, data } = await jsonResult('POST', '/api/onboarding', patch);
    if (!ok) { setGsSettingsMsg(refusalText(status, data), 'err-inline'); return false; }
    if (data.steps) { gs.status = data; paintOnboarding(); }
    return true;
  }
  function paintGsSettings() {
    const btn = document.getElementById('gsShowAgain');
    if (!btn || !gs.status) return;
    const { done, total } = { done: doneCount(gs.status), total: GETTING_STARTED_STEPS.length };
    btn.textContent = gs.status.hidden ? 'Show again' : 'Open checklist';
    const pillText = gsPillText(gs.status);
    setGsSettingsMsg(`${gs.status.hidden ? 'Hidden from the sidebar' : 'In the sidebar'} · ${done} of ${total} done${pillText ? ` · ${pillText}` : ''}`);
  }

  function maybeWelcome() {
    const s = gs.status;
    if (!s || s.welcomeSeen || gs.welcomeShown || setupDialog || (router.currentShownView !== 'new' && router.currentShownView !== 'chat')) return;
    if (s.fresh === true && !gs.setupShown) { gs.setupShown = true; openSetup({ entry: 'first' }); return; }
    if (allStepsDone(s)) { gs.welcomeShown = true; setOnboardingPrefs({ welcomeSeen: true }); return; }
    showWelcome();
  }
  function showWelcome({ force = false } = {}) {
    const modal = document.getElementById('welcome-modal');
    if (!modal || (!force && (gs.welcomeShown || gs.status?.welcomeSeen))) return;
    gs.welcomeShown = true;
    if (gsWelcomeUnbind) { gsWelcomeUnbind(); gsWelcomeUnbind = null; }
    setMobileNavOpen(false);
    const close = () => { modal.classList.add('hidden'); if (gsWelcomeUnbind) { gsWelcomeUnbind(); gsWelcomeUnbind = null; } };
    gsWelcomeUnbind = bindWelcome(modal, {
      win: window,
      onDoor: (step) => { close(); setOnboardingPrefs({ welcomeSeen: true }); startGuide(step); },
      onSkip: () => {
        close();
        setOnboardingPrefs({ welcomeSeen: true });
        if (router.currentShownView === 'chat') document.querySelector('[data-chat-page] textarea.ask-input')?.focus({ preventScroll: true });
      },
    });
    const hero = modal.querySelector('.ob-hero');
    if (hero) { hero.classList.remove('play'); void hero.getBoundingClientRect(); hero.classList.add('play'); }
    modal.classList.remove('hidden');
    modal.querySelector('[data-door]')?.focus?.();
  }

  const setupDlg = { engine: null, status: null, checked: '', asking: null };
  function paintClaudeSetupStatus() {
    if (!gs.status) return;
    const ok = !!gs.status.steps.claude;
    if (ok) for (const restore of [...deps.claudeSignedOutHints.values()]) restore();
    if (setupDlg.engine === 'claude') paintEngineSetupStatus();
  }
  function paintEngineSetupStatus() {
    const box = document.getElementById('engine-setup-status');
    if (!box || !setupDlg.engine) return;
    if (setupDlg.engine === 'claude') {
      if (!gs.status) return;
      const c = gs.status.claude || {};
      const ok = !!gs.status.steps.claude;
      const bin = c.bin || 'claude';
      box.className = `ob-setup-status ${ok ? 'ok' : 'err'}`;
      if (ok) box.textContent = c.auth === 'signed-in' ? `Found ${bin}, installed and signed in. You're set.` : `Found ${bin}. You're set.`;
      else if (c.auth === 'signed-out') box.textContent = `Found ${bin}, installed but not signed in yet. Run claude in a terminal, type /login, then check again.`;
      else box.textContent = c.hint || `"${bin}" is not on the PATH of the Worca server. Install it, then check again (restart the UI if PATH changed).`;
      if (!ok && c.auth === 'signed-out' && c.configDirectory) box.append(h(document, 'span', 'ob-setup-where', claudeCheckedWhere(c.configDirectory)));
    } else {
      const line = setupStatusLine(setupDlg.engine, setupDlg.status);
      box.className = `ob-setup-status${line.ok === null ? '' : line.ok ? ' ok' : ' err'}`;
      box.textContent = line.text;
    }
    if (setupDlg.checked) box.append(h(document, 'span', 'ob-setup-checked', setupDlg.checked));
  }
  function openEngineSetup(engine = 'claude') {
    const modal = document.getElementById('engine-setup-modal');
    if (!modal || !engineSetup(engine)) return;
    setupDlg.engine = engine;
    setupDlg.status = null;
    setupDlg.checked = '';
    const title = document.getElementById('engine-setup-title');
    if (title) title.textContent = setupTitle(engine);
    renderEngineSetup(document, document.getElementById('engine-setup-guide'), engine);
    paintSetupDocsLink(document.getElementById('engine-setup-docs'), engine);
    paintEngineSetupStatus();
    modal.classList.remove('hidden');
    engineSetupGuard?.opened();
    document.getElementById('engine-setup-check')?.focus?.();
    void recheckEngineSetup({ manual: false });
  }
  async function loadEngineSetup(engine, { recheck = false } = {}) {
    const { ok, status, data } = await jsonResult('GET', `/api/engines/${encodeURIComponent(engine)}/setup${recheck ? '?recheck=1' : ''}`);
    if (!ok) return { ok: false, error: refusalText(status, data, 'GET') };
    if (setupDlg.engine === engine) setupDlg.status = data;
    return { ok: true };
  }
  async function recheckEngineSetup({ manual = true } = {}) {
    const engine = setupDlg.engine;
    if (!engine || setupDlg.asking === engine) return;
    const btn = document.getElementById('engine-setup-check');
    setupDlg.asking = engine;
    if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
    let r;
    try { r = engine === 'claude' ? await loadOnboarding({ recheck: true }) : await loadEngineSetup(engine, { recheck: manual }); } finally {
      if (setupDlg.asking === engine) setupDlg.asking = null;
      if (btn && setupDlg.engine === engine) { btn.disabled = false; btn.textContent = 'Check again'; }
    }
    if (setupDlg.engine !== engine) return;
    const c = gs.status?.claude || {};
    if (!r.ok) setupDlg.checked = `Couldn't check just now: ${r.error}`;
    else if (manual && engine === 'claude') setupDlg.checked = gs.status?.steps?.claude ? 'Checked just now: signed in.' : c.auth ? 'Checked just now: still not signed in.' : 'Checked just now: still not found.';
    else if (manual) setupDlg.checked = setupCheckedLine(setupDlg.status);
    paintEngineSetupStatus();
  }
  const engineSetupEl = document.getElementById('engine-setup-modal');
  const engineSetupGuard = engineSetupEl ? guardModal(engineSetupEl, { kind: 'viewer', close: () => closeEngineSetup() }) : null;

  const onView = (v) => router.currentShownView === v;

  function gsWalk(hops, g) {
    let lastNav = null;
    for (const h of hops) {
      if (!h) continue;
      if (h.nav) {
        lastNav = h;
        if (g.passed.has(h.id)) continue;
        if (h.views.some(onView)) { g.passed.add(h.id); continue; }
        return h;
      }
      if (g.passed.has(h.id)) continue;
      const met = !h.info && typeof h.met === 'function' ? h.met() : null;
      // Why: Before the way-back rule, or a tour that moved on is sent back to the view it left.
      if (met && (h.skipWhenMet || !gsShowing(h.target))) continue;
      if (lastNav && !lastNav.views.some(onView)) return lastNav;
      if (h.info) return { ...h, next: true };
      if (!h.met || !met) return h;
      return { ...h, next: true, pre: true, text: h.already || h.text };
    }
    return null;
  }
  const gsRunPageHops = (first) => {
    const card = [...(gs.startedRunId ? [`#runs-list [data-run-id="${gs.startedRunId}"]`] : []), '#runs-list [data-run-id]'];
    const [view, param] = parseHash();
    if (view !== 'running' || !param) {
      return [{ id: 'card', info: true, nextLabel: 'Done', target: card,
        text: 'This is your run. Open it to follow what it is doing; a question it needs answered shows there too. When it finishes, its row says how it ended.' }];
    }
    const on = (sel) => [`#run-detail .rd ${sel}`, ...card];
    const asking = !!document.querySelector('#run-detail .rd .rd-questions:not([hidden])');
    return [
      { id: 'card', info: true, target: ['#run-detail .rd .rd-header .run-state-line', ...on('.rd-glance .rov-lead')], text: first },
      { id: 'facts', info: true, target: on('.rd-glance .rov-nums'),
        text: 'Time and cost so far, kept current while it works.' },
      asking ? { id: 'ask', info: true, target: on('.rd-questions .rd-ask-head'),
        text: 'A question from the run lands here, above its tabs. Answer, then Submit, and it carries on. The status line leads here too.' } : null,
      { id: 'rows', info: true, nextLabel: 'Done', target: on('.rd-tabs'),
        text: 'Each tab opens a part of the run: this Overview, the Diff of the changes so far, the Workflow and more. When it finishes, its card says how it ended.' },
    ].filter(Boolean);
  };
  function gsRunHops(g, mock) {
    const prompt = document.getElementById('prompt');
    const wf = document.getElementById('workflowSelect');
    const mockOn = () => !!(el.mock && el.mock.checked);
    const formErr = () => (document.getElementById('form-msg')?.textContent || '').trim();
    return [
      ...NEW_RUN('Every run starts here.'),
      state.runTarget === 'none' ? null : { id: 'project', target: '#projectSelect', lift: ['.select-wrap'], met: () => !noProjectPicked(),
        text: 'Pick the project the run happens in.',
        already: 'The run happens in the project picked here. Any registered folder works.' },
      mock ? null : {
        id: 'workflow', target: '#workflowSelect', lift: ['.select-wrap'],
        met: () => !(wf && !wf.hidden && capabilitiesOf(wf.value).decidesTopology),
        text: 'Choose a built-in workflow for this run. Default plans, builds and reviews in a loop. Auto would pick one for you.',
        already: 'The workflow for this run is picked here. Default plans, builds and reviews in a loop; Auto would pick one for you.',
      },
      { id: 'prompt', target: '#prompt', met: () => !(prompt && !prompt.hidden && !prompt.value.trim()),
        text: mock
          ? 'Describe any task. A mock run never reads it, so one line will do.'
          : 'Describe the task in a sentence or two. The planner asks when something matters.',
        already: mock
          ? 'The task goes here. A mock run never reads it, so what is there will do.'
          : 'The task goes here, in a sentence or two. The planner asks when something matters.' },
      { id: 'mock', target: '#mock-switch', toggle: true, met: () => mockOn() === mock || deps.serverMock.on,
        skipWhenMet: !mock,
        text: mock ? 'Mock mode runs the whole pipeline offline: no Claude calls, no tokens.' : 'Turn Mock mode off for a real run.',
        already: 'Mock mode is on: the whole pipeline runs offline, no Claude calls, no tokens.' },
      { id: 'start', target: '#start-btn', click: 'started', met: () => g.started && !(onView('new') && formErr()),
        text: mock
          ? 'Start it. Its page opens, and it appears under Runs in the sidebar.'
          : 'Start the run. Worca answers loop gates itself and pauses only for the questions that matter.' },
      NAV('runs', mock
        ? 'Your runs live under Runs. Open this one to follow it.'
        : 'Your runs live under Runs. Open this one to follow it; a finished run stays in its project group.', ['running', 'history']),
      ...gsRunPageHops(mock
        ? 'This is your run’s page. The line at the top of its card says what it is doing: the state, then the step.'
        : 'This is your run’s page. The line at the top of its card says what it is doing: the state, then the step, and whether it waits for you.'),
    ];
  }
  function gsAddProjectHops(g, navText, addText) {
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const head = [
      NAV('projects', navText),
      { id: 'add', target: '#project-add-btn', skipWhenMet: true, met: () => !!g.added || gsDialogUp('project-add-modal'), text: addText },
    ];
    const save = (text) => ({ id: 'save', mode: 'pointer', target: '#proj-add-save', click: 'added', met: () => !!g.added && !gsDialogUp('project-add-modal'), text });
    if (deps.projAddMode === 'clone') {
      return [...head,
        { id: 'url', mode: 'pointer', target: '#proj-clone-url', met: () => !!g.added || !!val('proj-clone-url'), skipWhenMet: !!g.added,
          text: 'Paste the repository’s https:// URL.', already: 'The repository’s URL goes here.' },
        save('Clone it. The project joins the list when the clone ends.'),
      ];
    }
    if (deps.projAddMode === 'folder') {
      return [...head,
        { id: 'path', mode: 'pointer', target: '#proj-add-path', met: () => !!g.added || !!val('proj-add-path'), skipWhenMet: !!g.added,
          text: 'Paste the folder’s path, or Choose folder… to pick it.',
          already: 'The folder’s path goes here.' },
        { id: 'name', mode: 'pointer', target: '#proj-add-name', met: () => !!g.added || !!val('proj-add-name'), skipWhenMet: !!g.added,
          text: 'Name it. This is how it appears in lists and pickers.',
          already: 'Its name: how it appears in lists and pickers.' },
        save('Add it. The dialog closes and the project joins the list.'),
      ];
    }
    return [...head,
      { id: 'name', mode: 'pointer', target: '#proj-add-name', met: () => !!g.added || !!val('proj-add-name'), skipWhenMet: !!g.added,
        text: 'Name it. worca creates a folder with this name in its projects folder.',
        already: 'Its name: worca creates a folder with this name.' },
      save('Create it. The dialog closes and the project joins the list.'),
    ];
  }
  function gsPhoneNavHop(hop) {
    if (!hop || !isPhoneNav()) return hop;
    const sels = Array.isArray(hop.target) ? hop.target : [hop.target];
    const inDrawer = sels.some((s) => typeof s === 'string' && !!document.querySelector(s)?.closest('#side-rail'));
    if (!inDrawer) return hop;
    if (!deps.mobileNavOpen) {
      const t = Array.isArray(hop.text) ? hop.text[0] : hop.text;
      return { target: '#mbar-menu', lift: ['.topnav'], text: `Open the menu. ${t || ''}`.trim() };
    }
    return { ...hop, lift: [...(hop.lift || []), '.sidebar'] };
  }
  function gsNextHop(step, g = gs.guide || {}) {
    const hop = gsWalk(gsHops(step, g), g);
    return hop ? gsPhoneNavHop(gsRaiseLevelHop(hop)) : hop;
  }
  function gsHops(step, g) {
    const projects = Array.isArray(state.projects) ? state.projects.length : 0;
    const needProject = (navText, addText) => (projects ? [] : gsAddProjectHops(g, navText, addText));
    switch (step) {
      case 'project':
        return [
          ...gsAddProjectHops(g, 'Projects live here: every run happens inside one of these folders.', 'Add one: the Add project dialog opens.'),
          { id: 'row', info: true, nextLabel: 'Done', target: '#projects-list .pl-item',
            text: 'Your project. Open the row for its settings, memory and history.' },
        ];
      case 'run':
        return [...needProject('A run needs a project first.', 'Add one here: the Add project dialog opens.'), ...gsRunHops(g, true)];
      case 'realRun':
        return [...needProject('A run needs a project first.', 'Add one here: the Add project dialog opens.'), ...gsRunHops(g, false)];
      case 'ask': {
        const input = document.querySelector('.ask-input');
        return [
          NAV('chat', 'Chat: ask about any run, agent or project in plain language.'),
          { id: 'question', target: '.ask-input', met: () => !!(input && input.value.trim()),
            text: 'Try “What did my last run change?” Or ask anything about a run, an agent or a project.',
            already: 'A question is already typed here. Anything about a run, an agent or a project works.' },
          { id: 'send', target: '.ask-send', click: 'asked', met: () => !!g.asked,
            text: 'Send it. Worca reads the run itself before answering.' },
          { id: 'answer', info: true, nextLabel: 'Done', target: '.ask-transcript',
            text: 'The answer lands here, with what it read to get there. Ask a follow-up any time. The thread keeps its context.' },
        ];
      }
      case 'workflows': {
        const lib = document.getElementById('wfv-library');
        const defPath = deps.wfvLibrary ? deps.wfvLibrary.folderOf('workflow', DEFAULT_WORKFLOW_ID) : ['workflows'];
        const defFolders = folderKeys(defPath);
        const defShown = () => !!lib && !!lib.querySelector(`.wfl-wf[data-id="${DEFAULT_WORKFLOW_ID}"]`);
        const run = Object.fromEntries(gsRunHops(g, false).filter(Boolean).map((h) => [h.id.replace('nav:', ''), h]));
        return [
          NAV('workflows', 'Workflows are the agent chains Worca runs. The built-in ones live here.'),
          { id: 'library', target: '#wfv-lib-toggle', lift: ['.wfv-float', '.wfv-stage'], met: () => !!lib && lib.dataset.open === 'true', skipWhenMet: true,
            text: 'Open the Library: your agents, scripts and saved workflows.' },
          { id: 'tab', target: '#wfv-library #wfl-tab-workflows', lift: ['.wfl'],
            met: () => !!lib && (lib.dataset.tab === 'workflows' || defShown()), skipWhenMet: true,
            text: 'Switch the Library to Workflows.' },
          { id: 'folder', target: [...defFolders.map((f) => `#wfv-library .wfl-folder[data-folder="${f}"][aria-expanded="false"]`), '#wfv-library .wfl-head.is-searching #wfl-close'], lift: ['.wfl'],
            met: () => defShown(), skipWhenMet: true,
            text: [...defFolders.map((f, i) => `Open “${folderLabel(f.split('/'))}”: ${i === defFolders.length - 1 ? 'the built-in Default workflow lives in this folder.' : 'the workflows Worca ships live here.'}`), 'Close the search: the folders are under it.'] },
          { id: 'open', target: [`#wfv-library .wfl-wf[data-id="${DEFAULT_WORKFLOW_ID}"]`, '#wfv-library .wfl-wf'], lift: ['.wfl'],
            met: () => !!(document.getElementById('wfv-name')?.value || '').trim(),
            text: 'Click Default: the built-in Plan → Refine → Implement → Review loop opens as a new copy you can change and save as your own.',
            already: 'A workflow is already on the canvas. Click Default to open a copy of the built-in Plan → Refine → Implement → Review loop.' },
          { id: 'canvas', info: true, target: '#wfv-canvas', lift: ['.wfv-stage'],
            text: 'This is the whole workflow. Each card is an agent or a script; the wires carry plans, code and reviews from one to the next. Drag cards in from the Library, rewire them, or select one to tune it.' },
          { id: 'chat', info: true, target: '#wfc', lift: ['.wfv-float', '.wfv-stage'],
            text: 'Or ask the chat: it adds and rewires steps, tunes models, and drafts new agents and scripts. It works on this canvas, while you watch.' },
          { id: 'back', target: '#wfv-back', lift: ['.wfv-float', '.wfv-stage'], met: () => currentView() !== 'workflows',
            text: 'Leave the editor. Runs start from New run.' },
          ...NEW_RUN('Now start a run with the workflow that fits your task. Every run starts here.'),
          state.runTarget === 'none' ? null : { id: 'project', target: '#projectSelect', lift: ['.select-wrap'], met: () => !noProjectPicked(),
            text: 'Pick the project the run happens in. The workflow you choose is remembered for it.',
            already: 'The run happens in the project picked here; the workflow you choose next is remembered for it.' },
          { id: 'pick', target: '#workflowSelect', lift: ['.select-wrap'], met: () => !!g.wfPicked,
            text: 'Every run picks its workflow here. Auto lets Worca choose; Default is the loop you just saw. Pick the one that fits your task.' },
          { ...run.prompt, text: 'Now describe the task for it, in a sentence or two. The planner asks when something matters.',
            already: 'The task goes here, in a sentence or two. The planner asks when something matters.' },
          { ...run.start, text: 'Start the run with that workflow. Mock mode, beside it, tries the loop offline first.' },
          run.runs,
          ...gsRunPageHops('This is your run’s page, on the workflow you picked. The line at the top of its card says what it is doing: the state, then the step.'),
        ];
      }
      case 'workspace': {
        const checked = () => document.querySelectorAll('#wiz-projects input:checked').length;
        return [
          ...(projects < 2 ? gsAddProjectHops(g, 'A workspace needs at least two projects.', 'Add another one here: the Add project dialog opens.') : []),
          NAV('workspaces', 'Workspaces live here.', ['workspace-create']),
          { id: 'create', target: '#ws-create-btn', skipWhenMet: true, met: () => onView('workspace-create'),
            text: 'A workspace runs one task across several projects at once. Create one.' },
          { id: 'name', target: '#wiz-name', met: () => !!(document.getElementById('wiz-name')?.value || '').trim(),
            text: 'Name the workspace.', already: 'The workspace’s name.' },
          { id: 'members', target: '#wiz-projects', met: () => checked() >= 2,
            text: 'Tick the projects that belong together (two or more).',
            already: 'The projects that belong together. Two or more are ticked.' },
          { id: 'scan', target: '#wiz-start-scan', final: true,
            text: 'Scan them. Worca starts a scan run you can follow under Runs; when it finishes, the workspace appears here with its description, ready to edit.' },
        ];
      }
      case 'teamMetrics': {
        const pre = needProject('Team metrics is enabled per project.', 'Add one here first: the Add project dialog opens.');
        const nav = NAV('projects', 'Team metrics is switched on per project, from its page here.');
        const pageOpen = () => !!deps.projDetail;
        const teamTab = () => document.getElementById('pd-tab-team');
        const tabActive = () => !!(teamTab() && teamTab().classList.contains('active'));
        const block = () => document.querySelector('#proj-detail .pd-team-metrics .tm-cell');
        const canEnable = () => !!document.querySelector('#proj-detail .tm-enable');
        const dialog = () => !!document.querySelector('#plugin-modal:not(.hidden) .tm-enable-submit');
        const needsGit = () => !!document.querySelector('#plugin-modal:not(.hidden) .pl-needs-git');
        const walk = [
          ...pre, nav,
          { id: 'open', target: ['#projects-list .pl-row[role="button"]', '#projects-list .pl-row'], skipWhenMet: true, met: pageOpen,
            text: 'Open a project: its page carries the team setup.' },
          { id: 'tab', target: '#pd-tab-team', lift: ['.pd-tabs'], skipWhenMet: true, met: tabActive,
            text: 'Team metrics and team policy live on the Team tab.' },
        ];
        if (!pageOpen() || !tabActive() || !block()) return [...walk, { id: 'enable', target: ['#proj-detail .tm-enable', '#proj-detail .pd-team-metrics'], met: () => false, text: 'Team metrics is switched on from the project’s Team tab.' }];
        if (!canEnable()) {
          const kind = block().dataset.kind || '';
          const on = !!kind && kind !== 'no-origin' && kind !== 'off';
          const change = !!block().querySelector('.tm-change');
          return [...walk, { id: 'why', info: true, nextLabel: 'Done', target: '#proj-detail .pd-team-metrics',
            text: on ? `Team metrics is already on for this project: every finished run is recorded on the shared branch. Include my runs is your own switch${change ? '; Change… points the project at another home' : ''}.`
              : 'Team metrics lives on a git remote. This project has none yet. Push it to one and “Set up metrics…” appears here.' }];
        }
        return [
          ...walk,
          { id: 'enable', target: '#proj-detail .tm-enable', skipWhenMet: true, met: dialog,
            text: 'Team metrics records every finished run on a shared git branch, for the whole team. Set it up here.' },
          needsGit() ? { id: 'submit', mode: 'pointer', info: true, nextLabel: 'Done', target: '#plugin-modal .pl-needs-git', text: 'Needs git' } :
          { id: 'submit', mode: 'pointer', target: '#plugin-modal .tm-enable-submit', final: true,
            text: 'Create the branch and enable it. From now on every finished run in this project is recorded there.' },
        ];
      }
      case 'teamPolicy': {
        const pre = needProject('A team policy is set per project.', 'Add one here first: the Add project dialog opens.');
        const nav = NAV('projects', 'A team policy is switched on per project, from its page here.', ['team-policy']);
        const pageOpen = () => !!deps.projDetail;
        const teamTab = () => document.getElementById('pd-tab-team');
        const tabActive = () => !!(teamTab() && teamTab().classList.contains('active'));
        const block = () => document.querySelector('#proj-detail .pd-team-policy .tp-cell');
        const canEnable = () => !!document.querySelector('#proj-detail .tp-enable');
        const dialog = () => !!document.querySelector('#plugin-modal:not(.hidden) .tp-enable-submit');
        const needsGit = () => !!document.querySelector('#plugin-modal:not(.hidden) .pl-needs-git');
        const walk = [
          ...pre, nav,
          { id: 'open', target: ['#projects-list .pl-row[role="button"]', '#projects-list .pl-row'], skipWhenMet: true, met: () => !!g.enabled || pageOpen(),
            text: 'Open a project: its page carries the team setup.' },
          { id: 'tab', target: '#pd-tab-team', lift: ['.pd-tabs'], skipWhenMet: true, met: () => !!g.enabled || tabActive(),
            text: 'Team policy lives on the Team tab, beside team metrics.' },
        ];
        if (g.enabled) {
          if (onView('team-policy')) {
            return [...walk, { id: 'page', info: true, nextLabel: 'Done', target: '#tp-body .tp-edit',
              text: 'Your policy home, empty for now. Edit policy sets the cost caps, models, plugins and guardrails; publishing puts them on the worca-policy branch for everyone who runs Worca on this repository.' }];
          }
          const on = !!document.querySelector('#proj-detail .tp-cell .tp-open');
          return [...walk, { id: 'after', info: true, nextLabel: 'Done', target: ['#proj-detail .tp-cell', '#proj-detail .pd-team-policy'],
            text: on ? 'Team policy is on for this project. Open takes you to the Team policy page, where the document is read and edited.'
              : 'Nothing was enabled. “Set up policy…” stays here for when you are ready.' }];
        }
        if (!pageOpen() || !tabActive() || !block()) return [...walk, { id: 'enable', target: ['#proj-detail .tp-enable', '#proj-detail .pd-team-policy'], met: () => false, text: 'A team policy is switched on from the project’s Team tab.' }];
        if (!canEnable()) {
          const kind = block().dataset.kind || '';
          const on = !!kind && kind !== 'no-origin' && kind !== 'off';
          const change = !!block().querySelector('.tp-change');
          return [...walk, { id: 'why', info: true, nextLabel: 'Done', target: '#proj-detail .pd-team-policy',
            text: on ? `Team policy is already on for this project. Open shows the document on the Team policy page${change ? '; Change… points the project at another home' : ''}.`
              : 'A team policy lives on a git remote. This project has none yet. Push it to one and “Set up policy…” appears here.' }];
        }
        return [
          ...walk,
          { id: 'enable', target: '#proj-detail .tp-enable', skipWhenMet: true, met: dialog,
            text: 'A team policy is one shared document (cost caps, models, plugins, guardrails) read by everyone who runs Worca on this repository. Set it up here.' },
          needsGit() ? { id: 'submit', mode: 'pointer', info: true, nextLabel: 'Done', target: '#plugin-modal .pl-needs-git', text: 'Needs git' } :
          { id: 'submit', mode: 'pointer', target: '#plugin-modal .tp-enable-submit', click: 'enabled', met: () => !!g.enabled && !gsDialogUp('plugin-modal'),
            text: 'Create the branch and enable it: here, on this repository, or following another project’s policy. It starts empty.' },
        ];
      }
      default:
        return [];
    }
  }

  function gsDestroySpot() { if (gs.spot) { gs.spot.destroy(); gs.spot = null; } }
  function endGuide() {
    gsDestroySpot();
    gs.guide = null;
    clearInterval(gs.poll); gs.poll = 0;
    for (const t of GS_WATCH_EVENTS) document.removeEventListener(t, gsOnPageChange, true);
  }
  function gsTargetClicked(hop) {
    const g = gs.guide;
    if (!g || g.hop !== hop) return;
    if (hop.click) g[hop.click] = true;
    if (hop.pre && !hop.toggle) g.passed.add(hop.id);
    if (hop.final) endGuide();
  }
  function gsOnPageChange(e) {
    const g = gs.guide;
    if (!g) return;
    if (e.type === 'click' && g.hop && gsHopContains(g.hop, e.target)) gsTargetClicked(g.hop);
    if (!gs.guide || g.final) return;
    if (g.hop && g.hop.pre && (e.type === 'change' || e.type === 'input') && gsHopContains(g.hop, e.target)) g.touched = true;
    if (g.hop && g.hop.id === 'pick' && e.type === 'change' && gsHopContains(g.hop, e.target)) g.wfPicked = true;
    const mine = g.seq;
    setTimeout(() => gsReconsider(mine), 0);
  }
  function gsReconsider(seq) {
    const cur = gs.guide;
    if (!cur || cur.seq !== seq) return;
    const h = cur.hop;
    if (h && h.id && h.met && !h.skipWhenMet) {
      if (!h.pre && h.met()) cur.passed.add(h.id);
      else if (h.pre && cur.touched && h.met()) cur.passed.add(h.id);
    }
    cur.touched = false;
    const next = gsNextHop(cur.step, cur);
    if (!next) { endGuide(); return; }
    if (gsHopKey(next) !== gsHopKey(h)) runGuide();
  }

  async function startGuide(step) {
    if (step === 'realRun' && gs.status?.claude?.auth === 'signed-out' && !gs.claudeAsked) { gs.claudeAsked = true; openEngineSetup('claude'); return; }
    const def = GETTING_STARTED_STEPS.find((s) => s.id === step);
    const need = def && def.level;
    if (need && !levelAtLeast(need)) {
      const info = LEVEL_INFO[need];
      const ok = await confirmModal({
        title: `Switch to ${info.label}?`,
        message: `“${def.label}” uses controls that ${LEVEL_INFO[currentLevel()].label} hides. `
          + `Switch to ${info.label} to follow the tour. You can change it back any time from your account menu.`,
        confirmLabel: `Switch to ${info.label} and start`,
        cancelLabel: 'Not now',
      });
      if (!ok) return;
      await deps.levelCtl.choose(need, { report: false });
      if (!levelAtLeast(need)) { deps.levelCtl.open(null, { keepMsg: true }); return; }
    }
    runGuideFor(step);
  }
  function runGuideFor(step) {
    endGuide();
    if (step === 'claude') { openEngineSetup('claude'); return; }
    gs.guide = { step, seq: ++gs.seq, hop: null, target: null, final: false, started: false, passed: new Set(), touched: false, view: router.currentShownView };
    for (const t of GS_WATCH_EVENTS) document.addEventListener(t, gsOnPageChange, true);
    const seq = gs.guide.seq;
    gs.poll = setInterval(() => gsReconsider(seq), 500);
    gsScrollTop();
    runGuide();
  }
  function runGuide() {
    const g = gs.guide;
    if (!g) return;
    const hop = gsNextHop(g.step, g);
    if (!hop) { endGuide(); return; }
    g.hop = hop; g.target = hop.target; g.final = !!hop.final; g.touched = false;
    const mine = g.seq;
    gsDestroySpot();
    gs.spot = createGuideSpot({
      target: hop.target, text: hop.text, mode: hop.mode || 'spotlight', lift: hop.lift || [], tries: 300,
      nextLabel: hop.nextLabel || 'Next',
      onNext: hop.next ? () => {
        if (!gs.guide || gs.guide.seq !== mine) return;
        gs.guide.passed.add(hop.id);
        runGuide();
      } : null,
      onDismiss: () => { if (gs.guide && gs.guide.seq === mine) endGuide(); },
      onTargetClick: () => {
        if (!gs.guide || gs.guide.seq !== mine) return;
        gsTargetClicked(hop);
      },
    });
  }
  function onboardingViewChanged(name) {
    if (gs.guide) {
      gs.guide.view = name;
      gsScrollTop();
      const mine = gs.guide.seq;
      setTimeout(() => gsReconsider(mine), 0);
    }
    if (name === 'new' || name === 'chat') { maybeWelcome(); if (gs.status === null) loadOnboarding(); }
    if (name === 'getting-started') { if (gs.status) paintShelf({ entering: true }); else loadOnboarding(); }
    document.querySelector('.gs-pill')?.classList.toggle('active', name === 'getting-started');
  }

  function wire() {
    document.getElementById('acct-team-setup')?.addEventListener('click', () => {
      const n = teamNoticeNow; if (!n) return;
      deps.acctFly.close();
      openSetup({ entry: 'team', step: 'review', team: n.home, teamHash: n.hash, teamLabel: n.label });
    });
    document.getElementById('setupRunAgain')?.addEventListener('click', () => openSetup({ entry: 'rerun' }));
    document.getElementById('gsShowAgain')?.addEventListener('click', async () => {
      if (!(await setOnboardingPrefs({ guidesReset: true, ...(gs.status && gs.status.hidden ? { hidden: false } : {}) }))) return;
      showView('getting-started');
    });
    document.getElementById('engine-setup-close')?.addEventListener('click', closeEngineSetup);
    document.getElementById('engine-setup-check')?.addEventListener('click', () => { void recheckEngineSetup(); });
  }

  return {
    gs, openSetup, paintTeamNotice, loadOnboarding, scheduleOnboardingRefresh, paintOnboarding, paintShelf,
    openEngineSetup, gsRunPageHops, gsHops, startGuide, onboardingViewChanged, wire,
    get setupDialog() { return setupDialog; },
  };
}
