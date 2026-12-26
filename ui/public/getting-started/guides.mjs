// ui/public/getting-started/guides.mjs — Getting started in the app: the shelf and its pill, the welcome, the setup and engine
// dialogs, and the guides that point at one control after another.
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

/** Shown once: an existing install with an empty Claude Code (or Codex) role learns that its steps now run on
 *  Worca's defaults instead of the CLI's own. Never over the welcome or the setup assistant, never on a fresh install
 *  (the assistant preselects the defaults there). A warn toast that stays until closed; roleDefaultsNoticeSeen is
 *  recorded when it shows. */
const ROLE_DEFAULTS_NOTICE = "Steps with no model now run on Worca's defaults (Opus 5.5 / Sonnet 5.5 / Haiku 5.5) instead of Claude Code's own default. Pick your own on the Models page, or choose 'Let Claude Code decide'.";

// ── Settings › General › Getting started ────────────────────────────────────
function setGsSettingsMsg(text, cls) {
  reportStatus(document.getElementById('gsSettingsMsg'), 'hint', text, cls);
}
function closeEngineSetup() { document.getElementById('engine-setup-modal')?.classList.add('hidden'); }
/** Ring the sidebar entry for `view` (on a phone gsPhoneNavHop rings the menu button first);
 *  New run has no sidebar entry: NEW_RUN rings the Runs row, then the Runs page's #runs-new.
 *  A view the user is already on is never a stop: the hop passes on arrival, without a ring. */
const NAV = (view, text, also = []) => ({
  id: `nav:${view}`, nav: view, views: [view, ...also], text,   // `also`: views reached from it that count as "there" (a wizard)
  target: [view === 'new' ? '#runs-new' : `.nav button[data-nav="${view}"]`],
});
/** The way to New run: the Runs row (passed on Runs or New run), then the Runs page's New run button. */
const NEW_RUN = (text) => [NAV('runs', 'Runs live here.', ['new']), NAV('new', text)];
const noProjectPicked = () => {
  const sel = document.getElementById('projectSelect');
  const targetIsProject = !!document.querySelector('#target-seg [data-target="project"].on');
  return !!(sel && targetIsProject && !sel.hidden && !(sel.value || '').trim());
};
/** A hop's control is on the page and not hidden (attribute or a hidden ancestor). */
const gsShowing = (target) => (Array.isArray(target) ? target : [target]).some((sel) => {
  const t = document.querySelector(sel);
  return !!t && !t.hidden && !t.closest('[hidden]');
});
const gsHopContains = (hop, node) => (Array.isArray(hop.target) ? hop.target : [hop.target])
  .some((sel) => { const t = document.querySelector(sel); return !!(t && node && t.contains(node)); });
/** The dialog is up (a .viewer-modal without `hidden`). */
const gsDialogUp = (id) => { const m = document.getElementById(id); return !!(m && !m.classList.contains('hidden')); };
/** An account popup is open (#acct-menu, #lvl-menu: the `hidden` attribute). */
const gsMenuUp = (id) => { const m = document.getElementById(id); return !!(m && !m.hidden); };
/** A guide never fails on a control the interface mode hides (docs/ui-levels.md): when every
 *  candidate target exists but sits above the mode, the hop becomes "raise the mode" — the
 *  account corner first, then the menu's Interface mode row, then the mode in its side menu.
 *  Choosing re-derives the original hop through the page watcher, like any other click. With
 *  the dialog open (Settings › General › Change…), the hop rings its card, then Done. */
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
  if (!need) return hop;                                   // not mounted yet: guide-spot waits for it
  const label = LEVEL_INFO[need].label;
  if (dialogUp) {
    return { target: `#mode-cards [data-level-choice="${need}"]`, mode: 'pointer', text: `Choose ${label}, then Done.` };
  }
  // An open account menu: point into it. Pointer hops draw no scrim, and the ring sits above the popups.
  if (gsMenuUp('lvl-menu')) {
    return { target: `#lvl-menu [data-level-choice="${need}"]`, mode: 'pointer', text: `Choose ${label}.` };
  }
  if (gsMenuUp('acct-menu')) {
    return { target: '#acct-lvl', mode: 'pointer', text: `Open Interface mode and choose ${label}.` };
  }
  return { target: ['#side-acct'],
    text: `This step is part of ${label} mode. Open your account menu to show it.` };
}
// A guide's next hop is a pure function of the page and of what this run has passed, so
// ANY interaction the user makes (typing the prompt, flipping Mock, a nav click) can move
// it on: after each one, re-derive the hop and re-light if it changed. Capture phase,
// because `toggle` does not bubble. A final hop ends on the target's own click instead.
const GS_WATCH_EVENTS = ['input', 'change', 'toggle', 'click'];
const gsHopKey = (h) => (h ? `${String(h.target)}|${h.text}|${h.next ? 1 : 0}` : '');
/** The main column's scrollport: a guide arriving on a view starts at its top,
 *  then glides down to the ringed control (guide-spot scrolls it into view). */
function gsScrollTop() {
  const main = document.querySelector('.main');
  if (main) main.scrollTop = 0;
}

export function createGuides({ host: el, deps }) {
  const {
    currentView, localStorage, router, showView, parseHash, state, setMobileNavOpen, isPhoneNav, confirmModal,
  } = deps;

  // ---------------------------------------------------------------------------
  // Getting started (docs/getting-started.md): the checklist shelf on New
  // pipeline, the sidebar pill, the one-time welcome, and the spotlight guides.
  // Completion is the SERVER's word (GET /api/onboarding, derived from the store
  // and PATH — never written here); this block only paints it and runs guides.
  // A guide is transient state: a reload clears it, the shelf re-summons it.
  // ---------------------------------------------------------------------------
  const gs = { status: null, settled: false, guide: null, spot: null, seq: 0, navigating: false, welcomeShown: false, setupShown: false, refreshTimer: 0, poll: 0, startedRunId: "" };
  let gsPillHost = null;
  let gsWelcomeUnbind = null;
  let setupDialog = null;
  /** The ready screen's facts: Setup is marked finished, the Claude sign-in is read fresh, then `missing` names what is
   *  still open (`['provider']` while no model provider is signed in). Null when marking Setup finished fails. */
  async function finishSetup() {
    if (!(await setOnboardingPrefs({ setupFinished: true }))) return null;
    await loadOnboarding({ recheck: true });
    return { missing: gs.status && gs.status.providerSignedIn === false ? ['provider'] : [] };
  }
  /** The setup assistant. A second open while one is up moves it to `step` instead. */
  function openSetup({ entry = 'rerun', step = 'welcome', team = null, teamHash = null, teamLabel = null } = {}) {
    if (setupDialog) { setupDialog.goTo(step); return; }
    setMobileNavOpen(false);
    const deps = { finishSetup };
    setupDialog = openSetupAssistant({ doc: document, entry, step, team, teamLabel, deps, onClose: (how, { applied = false, next, readyShown = false, finishing = false } = {}) => {
      setupDialog = null;
      if (applied && currentView() === 'settings') void paintSetupSummary(document, document.getElementById('setupSummary'), proxyFetchJson);
      if (next) location.hash = next;
      // A first start always continues to the welcome; a finished re-run that applied something ends on the
      // doors, and a Finish with nothing applied goes back to the page; a fix-it run (entry 'fix') returns to
      // the page it came from.
      // A first start that reached the ready screen (or is finishing) never gets the welcome on top of it, now or on a later
      // visit to #new: the welcome is marked seen.
      if (entry === 'first') {
        if (readyShown || finishing) { gs.welcomeShown = true; void setOnboardingPrefs({ welcomeSeen: true }); }
        else showWelcome();
      }
      else if (entry === 'rerun' && how === 'done' && applied) showWelcome({ force: true });
      // Apply then Continue, or Finish when nothing differs. Skip all / Escape keep the notice.
      else if (entry === 'team' && how === 'done' && team && teamHash) { markTeamSeen(team, teamHash); void paintTeamNotice(); }
    } });
  }

  function readTeamSeen() { try { const v = JSON.parse(localStorage.getItem(TEAM_SEEN_KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } }
  function markTeamSeen(home, hash) {
    try { localStorage.setItem(TEAM_SEEN_KEY, JSON.stringify({ ...readTeamSeen(), [home]: hash })); } catch { /* private mode: shows again next time */ }
  }
  let teamNoticeNow = null;
  /** The account menu's team row: the cheap ?homes=1 read, no catalog and no claude probe. */
  async function paintTeamNotice() {
    const btnEl = document.getElementById('acct-team-setup'); if (!btnEl) return;
    const { ok, data } = await jsonResult('GET', '/api/setup/team?homes=1');
    teamNoticeNow = ok ? teamNotice(data.homes, readTeamSeen()) : null;
    btnEl.hidden = !teamNoticeNow;
    if (teamNoticeNow) btnEl.querySelector('.mi-lbl').textContent = teamNoticeNow.label;
    if (deps.acctFly.isOpen()) deps.acctFly.reposition();
  }
  /** The pill is the nav's first row (New run has no sidebar row: it is the top bar's button).
   *  Mounted here, not in the shell, so the sidebar's static button census (ui-onboarding-shell,
   *  ui-levels) is untouched. */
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

  /** Resolves `{ ok: true }`, or `{ ok: false, error }` when the request failed (Check again says why). */
  async function loadOnboarding({ recheck = false } = {}) {
    const { ok, status, data } = await jsonResult('GET', recheck ? '/api/onboarding?recheck=1' : '/api/onboarding');
    if (!ok) return { ok: false, error: refusalText(status, data, 'GET') };
    // The boot tests stub fetch with one generic payload: anything without a
    // `steps` object is not ours and paints nothing.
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
  /** Coalesce the change broadcasts (a finished run fires several) into one refetch. */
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
  /** The shelf lives on its own page and is painted on entry (the reveal plays then)
   *  and on every status change while the page is open; a hidden checklist still
   *  paints here — this page IS the checklist, Hide only takes the pill out of the rail. */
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

  // ── Welcome (one-time) ──────────────────────────────────────────────────────
  function maybeWelcome() {
    const s = gs.status;
    // The welcome greets the home page: Chat since worca Chat, New run before it.
    if (!s || s.welcomeSeen || gs.welcomeShown || setupDialog || (router.currentShownView !== 'new' && router.currentShownView !== 'chat')) return;
    // A fresh install meets the setup assistant first, once per page load; its close shows the welcome.
    if (s.fresh === true && !gs.setupShown) { gs.setupShown = true; openSetup({ entry: 'first' }); return; }
    // Nothing left to teach: an install that has done everything skips the welcome.
    if (allStepsDone(s)) { gs.welcomeShown = true; setOnboardingPrefs({ welcomeSeen: true }); return; }
    showWelcome();
  }
  /** The welcome's three doors. `force`: after a re-run's Apply, even when the welcome was seen before. */
  function showWelcome({ force = false } = {}) {
    const modal = document.getElementById('welcome-modal');
    if (!modal || (!force && (gs.welcomeShown || gs.status?.welcomeSeen))) return;
    gs.welcomeShown = true;
    if (gsWelcomeUnbind) { gsWelcomeUnbind(); gsWelcomeUnbind = null; }   // never two sets of door listeners
    setMobileNavOpen(false);   // a phone drawer opened before the onboarding fetch landed must not stay up behind the dialog
    const close = () => { modal.classList.add('hidden'); if (gsWelcomeUnbind) { gsWelcomeUnbind(); gsWelcomeUnbind = null; } };
    gsWelcomeUnbind = bindWelcome(modal, {
      win: window,
      onDoor: (step) => { close(); setOnboardingPrefs({ welcomeSeen: true }); startGuide(step); },
      // On Chat the composer is the page's control: Skip (Escape, the backdrop) hands it the focus the dialog held.
      onSkip: () => {
        close();
        setOnboardingPrefs({ welcomeSeen: true });
        if (router.currentShownView === 'chat') document.querySelector('[data-chat-page] textarea.ask-input')?.focus({ preventScroll: true });
      },
    });
    // Restart the hero's entrance each time the dialog opens (the SVG is static markup).
    const hero = modal.querySelector('.ob-hero');
    if (hero) { hero.classList.remove('play'); void hero.getBoundingClientRect(); hero.classList.add('play'); }
    modal.classList.remove('hidden');
    modal.querySelector('[data-door]')?.focus?.();
  }

  // ── Connect <engine>: one setup dialog for every chat engine (ui/public/engine-setup.mjs) ─────────────────
  // Claude's is also Getting started's "claude" step (the one step with no control to ring): its status is the onboarding
  // payload's, and Check again re-reads GET /api/onboarding. Every other engine's is GET /api/engines/<engine>/setup:
  // installed here (a few stat()s), then its readiness. `engine` is the engine shown, `status` that engine's answer,
  // `checked` the line every press of Check again leaves, `asking` the engine a check is out for.
  const setupDlg = { engine: null, status: null, checked: '', asking: null };
  /** The Claude status box (signed in, signed out and where it looked, not found); also repaints the wizards' signed-out
   *  lines, which are stale once the CLI checks out, whatever the dialog shows. */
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
      // Signed out: the folder the CLI read. A server with another HOME reads another sign-in than the terminal.
      if (!ok && c.auth === 'signed-out' && c.configDirectory) box.append(h(document, 'span', 'ob-setup-where', claudeCheckedWhere(c.configDirectory)));
    } else {
      const line = setupStatusLine(setupDlg.engine, setupDlg.status);
      box.className = `ob-setup-status${line.ok === null ? '' : line.ok ? ' ok' : ' err'}`;
      box.textContent = line.text;
    }
    if (setupDlg.checked) box.append(h(document, 'span', 'ob-setup-checked', setupDlg.checked));
  }
  /** Open the setup dialog on `engine` (a chat engine; anything else opens nothing). */
  function openEngineSetup(engine = 'claude') {
    const modal = document.getElementById('engine-setup-modal');
    if (!modal || !engineSetup(engine)) return;
    setupDlg.engine = engine;
    setupDlg.status = null;
    // A fresh open starts with no "Checked just now" line.
    setupDlg.checked = '';
    const title = document.getElementById('engine-setup-title');
    if (title) title.textContent = setupTitle(engine);
    renderEngineSetup(document, document.getElementById('engine-setup-guide'), engine);
    paintSetupDocsLink(document.getElementById('engine-setup-docs'), engine);
    paintEngineSetupStatus();
    modal.classList.remove('hidden');
    engineSetupGuard?.opened();
    document.getElementById('engine-setup-check')?.focus?.();
    // The page's answer may predate an install or a sign-in (or a transient signed-out probe): ask again on open.
    void recheckEngineSetup({ manual: false });
  }
  /** GET /api/engines/<engine>/setup into setupDlg.status (`recheck`: Check again, past the readiness cache). */
  async function loadEngineSetup(engine, { recheck = false } = {}) {
    const { ok, status, data } = await jsonResult('GET', `/api/engines/${encodeURIComponent(engine)}/setup${recheck ? '?recheck=1' : ''}`);
    if (!ok) return { ok: false, error: refusalText(status, data, 'GET') };
    if (setupDlg.engine === engine) setupDlg.status = data;
    return { ok: true };
  }
  /** Check again: "Checking…" and disabled while it asks; then a line every time (`manual`: the button, not the open).
   *  An answer for an engine the dialog no longer shows paints nothing. */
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
  // Read-only status: a backdrop click or Escape closes it.
  const engineSetupEl = document.getElementById('engine-setup-modal');
  const engineSetupGuard = engineSetupEl ? guardModal(engineSetupEl, { kind: 'viewer', close: () => closeEngineSetup() }) : null;

  // ── Guides ──────────────────────────────────────────────────────────────────
  // Each hop is derived from REAL UI state at the moment it is needed (which view
  // is open? is the Advanced disclosure open? is Mock on?), never from a step
  // counter, so a guide can never desync from the page. Getting to another view
  // is itself a hop: the sidebar entry is ringed and the user's own click routes,
  // so they learn where things live. `final` hops end the guide on the click.
  const onView = (v) => router.currentShownView === v;

  // A guide is an ORDERED list of hops. Each names one real control and, for most, the page
  // state it asks for (`met`): a project picked, a task typed, Mock on. The lit hop is the
  // first the guide has not PASSED. A hop passes when its state arrives while it is lit. A hop
  // whose state was already right when the guide reached it is still lit — a replay walks
  // every stop again, since the user may have forgotten what a control is for — and passes
  // on Next, on the control's own click (a toggle excepted: its click would undo the state),
  // or on a change made to the control. Explanation-only hops (`info`) pass on Next alone.
  // A hop that opens something (`skipWhenMet`: a dialog, a sheet, a panel) is never passed —
  // it is skipped while open and re-lights when closed. Passing is per guide run, never
  // stored; the state itself is always read from the page, so a guide can never desync from it.
  //   { id, target, text, lift?, mode?, met?, already?, info?, nextLabel?, skipWhenMet?, toggle?, final?, click?, nav? }
  function gsWalk(hops, g) {
    let lastNav = null;   // the way to the stops that follow it: leaving their view re-lights it
    for (const h of hops) {
      if (!h) continue;
      if (h.nav) {
        lastNav = h;
        if (g.passed.has(h.id)) continue;
        if (h.views.some(onView)) { g.passed.add(h.id); continue; }   // arriving is the pass, so it never re-lights on the way back
        return h;
      }
      if (g.passed.has(h.id)) continue;
      // Nothing to do here on any view (an open sheet's pill, an open dialog's button, an expanded
      // panel, a hidden field): decided BEFORE the way-back rule, or leaving the view would re-light
      // its nav for it.
      const met = !h.info && typeof h.met === 'function' ? h.met() : null;
      // Why: Before the way-back rule, or a tour that moved on is sent back to the view it left.
      if (met && (h.skipWhenMet || !gsShowing(h.target))) continue;
      if (lastNav && !lastNav.views.some(onView)) return lastNav;
      if (h.info) return { ...h, next: true };
      if (!h.met || !met) return h;                           // final / Start (the click is the whole point), or unmet
      return { ...h, next: true, pre: true, text: h.already || h.text };
    }
    return null;
  }
  /** The run just started, on its own page (beginRun opens it): the closing stops of every tour
   *  that starts one — what it is doing, its numbers, a waiting question (only while one waits),
   *  then the tabs that open each part of it. `first` is the tour's own line for the first stop.
   *  On the Runs list instead (the user went back), one stop on the run's row. */
  const gsRunPageHops = (first) => {
    // The run Start just began (beginRun notes it) when it is on the list; the first row otherwise.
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
  /** The two run steps: nav → project → (workflow) → task → Mock → Start → Runs → the run's page. */
  function gsRunHops(g, mock) {
    const prompt = document.getElementById('prompt');
    const wf = document.getElementById('workflowSelect');
    const mockOn = () => !!(el.mock && el.mock.checked);   // the switch sits beside Start run at every mode
    const formErr = () => (document.getElementById('form-msg')?.textContent || '').trim();
    return [
      ...NEW_RUN('Every run starts here.'),
      // A run without a project has no project to pick (its select is hidden).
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
      // A server in mock mode locks the switch on (applyServerMock): nothing to turn off, so met.
      { id: 'mock', target: '#mock-switch', toggle: true, met: () => mockOn() === mock || deps.serverMock.on,
        skipWhenMet: !mock,   // a real run mentions the switch only when it has to be turned off
        text: mock ? 'Mock mode runs the whole pipeline offline: no Claude calls, no tokens.' : 'Turn Mock mode off for a real run.',
        already: 'Mock mode is on: the whole pipeline runs offline, no Claude calls, no tokens.' },
      // A refused form (the message under Start) keeps ringing Start.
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
  /** Add a project, through the Add project dialog: the prelude of every tour that needs a project. */
  function gsAddProjectHops(g, navText, addText) {
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    // Opening the dialog is skipped while it is up and re-lights if it is closed; once the
    // project is added the dialog hops are all met for good. The dialog hops follow its segment
    // (New · Folder · Clone from URL): the 500 ms guide poll re-derives them, so a switch moves the ring.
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
  /** On a phone the sidebar is a shut drawer whose buttons still have a box, so guide-spot
   *  would ring them off-screen. A hop whose control lives in #side-rail first rings the
   *  menu button — a stand-in with no id, so it is never "passed" and opening the drawer
   *  re-derives the real hop — and, once the drawer is open, lifts the drawer above the scrim. */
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
  // Every tour runs to its LOGICAL end — the thing the tile promises — not to the first click of
  // a multi-step action: a project is registered (not just the dialog opened), a run is on its page
  // under Runs, a workspace is saved, team metrics is enabled, a policy home is on its page, the
  // answer has landed. A tour
  // that needs a project first walks the whole Add project dialog and then carries on.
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
        // worca Chat: Ask Worca is the Chat page — its sidebar row first (a nav hop: the user's own click routes, so the
        // composer is never ringed on a page where it is not on screen), then the composer.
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
        // Workflows: open the Library, open Default, read the canvas and the chat — then leave the editor
        // and start a run from New run (the pick persists the workflow: that is the derived tick).
        const lib = document.getElementById('wfv-library');
        // The Library opens on Workflows; Default sits in its Built-in folder — in its domain's folder when the
        // built-ins span more than one domain. Every folder on that path still folded is a target, outermost first: the
        // first one showing is rung, and opening it moves the ring in. Once Default's row shows — there, or in a search's
        // flat list — the hops are done. gsHops is re-derived on every reconsider, so the path follows the list as it loads.
        const defPath = deps.wfvLibrary ? deps.wfvLibrary.folderOf('workflow', DEFAULT_WORKFLOW_ID) : ['workflows'];
        const defFolders = folderKeys(defPath);
        const defShown = () => !!lib && !!lib.querySelector(`.wfl-wf[data-id="${DEFAULT_WORKFLOW_ID}"]`);
        const run = Object.fromEntries(gsRunHops(g, false).filter(Boolean).map((h) => [h.id.replace('nav:', ''), h]));
        return [
          NAV('workflows', 'Workflows are the agent chains Worca runs. The built-in ones live here.'),
          { id: 'library', target: '#wfv-lib-toggle', lift: ['.wfv-float', '.wfv-stage'], met: () => !!lib && lib.dataset.open === 'true', skipWhenMet: true,
            text: 'Open the Library: your agents, scripts and saved workflows.' },
          // A search query lists its matches flat, with no folder rows: ✕ (while the search is open) closes it and clears it.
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
          // The pick is saved per project (PATCH /api/config), so a project has to be picked first.
          state.runTarget === 'none' ? null : { id: 'project', target: '#projectSelect', lift: ['.select-wrap'], met: () => !noProjectPicked(),
            text: 'Pick the project the run happens in. The workflow you choose is remembered for it.',
            already: 'The run happens in the project picked here; the workflow you choose next is remembered for it.' },
          // Only the user's own pick counts (a `change` on the picker, noted by the watcher): choosing
          // a project loads its remembered workflow into the picker, and that must not end the tour.
          { id: 'pick', target: '#workflowSelect', lift: ['.select-wrap'], met: () => !!g.wfPicked,
            text: 'Every run picks its workflow here. Auto lets Worca choose; Default is the loop you just saw. Pick the one that fits your task.' },
          // Then the run itself, so the tour ends on something visibly final (the run's card), not on
          // a form. The Mock switch is left to the user: mentioned at Start, never rung — a real run is
          // a fine outcome here, and so is an offline one.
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
          NAV('workspaces', 'Workspaces live here.', ['workspace-create']),   // the wizard is part of the way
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
        // The control lives on the project page's Team tab (the Projects row only carries a status
        // chip): first the row, then the tab pill, then the block — or, for a project with no origin
        // remote, the block that explains why, so the tour never lights nothing. The plan is re-derived
        // after every hop, so each readiness check looks at what is on screen now.
        const pre = needProject('Team metrics is enabled per project.', 'Add one here first: the Add project dialog opens.');
        const nav = NAV('projects', 'Team metrics is switched on per project, from its page here.');
        const pageOpen = () => !!deps.projDetail;
        const teamTab = () => document.getElementById('pd-tab-team');
        const tabActive = () => !!(teamTab() && teamTab().classList.contains('active'));
        const block = () => document.querySelector('#proj-detail .pd-team-metrics .tm-cell');
        const canEnable = () => !!document.querySelector('#proj-detail .tm-enable');
        const dialog = () => !!document.querySelector('#plugin-modal:not(.hidden) .tm-enable-submit');
        const needsGit = () => !!document.querySelector('#plugin-modal:not(.hidden) .pl-needs-git');   // no git, a source off GitHub: its submit is disabled
        const walk = [
          ...pre, nav,
          { id: 'open', target: ['#projects-list .pl-row[role="button"]', '#projects-list .pl-row'], skipWhenMet: true, met: pageOpen,
            text: 'Open a project: its page carries the team setup.' },
          { id: 'tab', target: '#pd-tab-team', lift: ['.pd-tabs'], skipWhenMet: true, met: tabActive,
            text: 'Team metrics and team policy live on the Team tab.' },
        ];
        if (!pageOpen() || !tabActive() || !block()) return [...walk, { id: 'enable', target: ['#proj-detail .tm-enable', '#proj-detail .pd-team-metrics'], met: () => false, text: 'Team metrics is switched on from the project’s Team tab.' }];
        if (!canEnable()) {
          // Already on (a replay), or no origin remote: nothing to enable — explain, on the block
          // that holds (or would hold) the button. The cell names its state (data-kind).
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
        // The same walk as team metrics — the row, the Team tab, "Set up team policy…", the dialog's
        // submit — but it does not end on the click: enabling a home lands the app on the Team policy
        // page, so the tour closes there, on Edit policy, where caps, models and plugins are actually
        // set. A project pointed at another home stays on its page, and the closing stop is the block
        // that now says so. `g.enabled` (the submit's click) carries the walk past the page hops,
        // because the routing leaves the page — and the checks that read it — behind.
        const pre = needProject('A team policy is set per project.', 'Add one here first: the Add project dialog opens.');
        const nav = NAV('projects', 'A team policy is switched on per project, from its page here.', ['team-policy']);   // the new home's page is where it ends
        const pageOpen = () => !!deps.projDetail;
        const teamTab = () => document.getElementById('pd-tab-team');
        const tabActive = () => !!(teamTab() && teamTab().classList.contains('active'));
        const block = () => document.querySelector('#proj-detail .pd-team-policy .tp-cell');
        const canEnable = () => !!document.querySelector('#proj-detail .tp-enable');
        const dialog = () => !!document.querySelector('#plugin-modal:not(.hidden) .tp-enable-submit');
        const needsGit = () => !!document.querySelector('#plugin-modal:not(.hidden) .pl-needs-git');   // no git, a source off GitHub: its submit is disabled
        const walk = [
          ...pre, nav,
          { id: 'open', target: ['#projects-list .pl-row[role="button"]', '#projects-list .pl-row'], skipWhenMet: true, met: () => !!g.enabled || pageOpen(),
            text: 'Open a project: its page carries the team setup.' },
          { id: 'tab', target: '#pd-tab-team', lift: ['.pd-tabs'], skipWhenMet: true, met: () => !!g.enabled || tabActive(),
            text: 'Team policy lives on the Team tab, beside team metrics.' },
        ];
        if (g.enabled) {
          // Past the dialog. A new home: the app routed to its page — close on Edit policy. Otherwise
          // (a follow, or a dialog closed after a failed attempt) the block on the project page says
          // what happened.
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
          // Already on (a replay), or no origin remote: nothing to enable — explain, on the block.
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
  /** The lit control was clicked: a final hop is the whole guide; a `click` hop notes it (Start
   *  run, Send, Add project) so a later hop can ask for it; a click on an already-right control
   *  acknowledges it (a toggle's click undoes the state instead, so it is left to the watcher).
   *  Reached from the page watcher AND from the spot's own listener (idempotent), so a click
   *  counts even while the spot is re-acquiring a repainted control. */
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
    // A change made to an already-right control (re-picking the project, editing the task)
    // is the user's own "got it" for that hop.
    if (g.hop && g.hop.pre && (e.type === 'change' || e.type === 'input') && gsHopContains(g.hop, e.target)) g.touched = true;
    // The workflows tour ends on the user's pick in the picker — the event, not the value, which
    // the page also sets by itself (a project's remembered workflow).
    if (g.hop && g.hop.id === 'pick' && e.type === 'change' && gsHopContains(g.hop, e.target)) g.wfPicked = true;
    const mine = g.seq;
    setTimeout(() => gsReconsider(mine), 0);
  }
  function gsReconsider(seq) {
    const cur = gs.guide;
    if (!cur || cur.seq !== seq) return;
    const h = cur.hop;
    if (h && h.id && h.met && !h.skipWhenMet) {   // a skipWhenMet hop (opens something) is never passed: it re-lights when closed
      if (!h.pre && h.met()) cur.passed.add(h.id);                    // the state the lit hop asked for arrived
      else if (h.pre && cur.touched && h.met()) cur.passed.add(h.id);  // the control was changed and is still right
    }
    cur.touched = false;
    const next = gsNextHop(cur.step, cur);
    if (!next) { endGuide(); return; }
    if (gsHopKey(next) !== gsHopKey(h)) runGuide();
  }

  // A step whose controls sit above the interface mode (docs/ui-levels.md) asks ONCE, before the tour
  // moves the user anywhere: a mid-tour detour to the account menu reads as the guide losing its place.
  // Declining leaves the mode and the page as they were. (gsRaiseLevelHop stays as the fallback for a
  // mode lowered while a tour runs.)
  async function startGuide(step) {
    // A real run needs a model: signed out, show the sign-in steps first. Once per page, since an install on routed models has none to do.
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
      await deps.levelCtl.choose(need, { report: false });   // a refusal reads once: in the dialog below, no toast
      if (!levelAtLeast(need)) { deps.levelCtl.open(null, { keepMsg: true }); return; }   // save failed and reverted: show why
    }
    runGuideFor(step);
  }
  /** Every start is a fresh walk from the first hop: nothing from an earlier run of the
   *  same guide carries over, so a replay explains every stop again. */
  function runGuideFor(step) {
    endGuide();
    if (step === 'claude') { openEngineSetup('claude'); return; }
    gs.guide = { step, seq: ++gs.seq, hop: null, target: null, final: false, started: false, passed: new Set(), touched: false, view: router.currentShownView };
    for (const t of GS_WATCH_EVENTS) document.addEventListener(t, gsOnPageChange, true);
    // Some outcomes arrive after the click's own tick (a workflow loading onto the
    // canvas, a list fetching): a slow poll catches those — a few DOM reads, only
    // while a guide is up.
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
      target: hop.target, text: hop.text, mode: hop.mode || 'spotlight', lift: hop.lift || [], tries: 300,   // ~5 s: a list may still be fetching
      nextLabel: hop.nextLabel || 'Next',
      onNext: hop.next ? () => {
        if (!gs.guide || gs.guide.seq !== mine) return;
        gs.guide.passed.add(hop.id);
        runGuide();
      } : null,
      onDismiss: () => { if (gs.guide && gs.guide.seq === mine) endGuide(); },
      onTargetClick: () => {
        if (!gs.guide || gs.guide.seq !== mine) return;
        gsTargetClicked(hop);   // every other hop hands over to the page watcher, which re-lights the next control
      },
    });
  }
  /** A view switch while a guide runs (the ringed nav entry, or the app routing
   *  after Start run): the page starts at the top and the hop is re-derived. */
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

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    document.getElementById('acct-team-setup')?.addEventListener('click', () => {
      const n = teamNoticeNow; if (!n) return;
      deps.acctFly.close();
      openSetup({ entry: 'team', step: 'review', team: n.home, teamHash: n.hash, teamLabel: n.label });
    });
    // Settings › General › Setup assistant: Run setup.
    document.getElementById('setupRunAgain')?.addEventListener('click', () => openSetup({ entry: 'rerun' }));
    document.getElementById('gsShowAgain')?.addEventListener('click', async () => {
      // Show again also brings every How it works mark back (one POST, so a refusal leaves both as they were).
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
