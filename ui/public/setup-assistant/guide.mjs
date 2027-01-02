import { layoutDialog } from '../dialog-layout.mjs';
import { guardModal, askDiscard, focusables, trapTabKey } from '../modal-guard.mjs';
import { fetchJson as cardFetchJson } from '../settings-network-proxy.mjs';
import { copilotBlockHost } from '../../../src/shared/ghe-host.mjs';
import { ROLE_LABELS } from '../../../src/shared/model-roles.mjs';
import {
  GUIDE_STEPS, stepId, TEST_PASS_MS, LOGIN_RETRY_STEPS, networkSavedLine, copilotHostOf, initialAnswers, buildApplyBody,
  nextGate, networkAnswered, stepDiffers, resetStep, syncImports, pendingCopilotModels, modelsTab,
  readyState, onlyRoleTestsFailed, proxyKey, stepOfField,
} from './answers.mjs';
import { el as make, button as makeButton } from './ui.mjs';
import { createCopilotFlow } from './copilot-flow.mjs';
import { paintWelcome } from './step-welcome.mjs';
import { paintNetwork } from './step-network.mjs';
import { paintHarness, runHarnessTag } from './step-harness.mjs';
import { paintModels } from './step-models.mjs';
import { paintRoles } from './step-roles.mjs';
import { paintPreferences } from './step-preferences.mjs';
import { paintReview } from './step-review.mjs';
import { paintApplying, paintReady } from './screen-apply.mjs';
import { isObj } from '../../../src/shared/is.mjs';
import { fieldError } from '../feedback.mjs';
import { refusalText } from '../http.mjs';

export { teamNotice, TEAM_SEEN_KEY } from './answers.mjs';

const PAINTERS = Object.freeze({ welcome: paintWelcome, network: paintNetwork, harness: paintHarness, models: paintModels, roles: paintRoles,
  prefs: paintPreferences, review: paintReview, apply: paintApplying, ready: paintReady });

const TITLES = Object.freeze({
  welcome: ['Start with what’s on this machine'],
  network: ['Connect this machine to the internet'],
  harness: ['Choose the harnesses you want to use'],
  models: ['Add models from your providers'],
  roles: ['Choose preferred models for each job'],
  prefs: ['Set how you want to work'],
  review: ['Check your choices and apply them'],
  apply: ['Applying your setup', 'Your settings are saved first. Then each step runs in order.'],
});
const STOPPED_TITLE = 'Setup stopped';
const MAY_RUN_TITLE = 'Setup may still be running';
const ENTRY_TAGS = Object.freeze({ team: 'Your team has a recommended setup' });
const UNREACHABLE = 'Worca could not be reached. Check that it is still running.';
const UNANSWERED = 'Worca could not be reached. Check that it is still running, then check what was changed before you try again.';
const LOST = 'Worca lost track of this setup. Check the rows, then go back to review.';
const RETRY_PASSWORD = 'Type the proxy password again to retry';
const KEPT_LINE = 'What ran before the failed step stays saved.';
const REFUSED_LINE = 'A refused step is not an error: the rest is saved.';
const SECOND_STEPS = Object.freeze(['network', 'harness', 'models', 'roles', 'prefs']);

const savedCopilotAnswers = (pv) => ({ copilotAccount: pv?.copilot?.accountType || 'individual', copilotHost: pv?.copilot?.enterpriseHost || '' });
const copilotAnswerHost = (a) => copilotHostOf(a.copilotAccount, a.copilotHost);
const copilotConnectedIn = (pv) => !!pv?.copilot?.connected || pv?.broker?.providers?.copilot?.state === 'set';

export function openSetupAssistant({ doc = globalThis.document, fetchJson = cardFetchJson, entry = 'first', step = 'welcome', team: teamHome = null, teamLabel = null,
  onClose = () => {}, now = () => Date.now(), deps = {},
  timers = { setTimeout: (f, ms) => doc.defaultView.setTimeout(f, ms), clearTimeout: (t) => doc.defaultView.clearTimeout(t) } } = {}) {
  const finishSetup = typeof deps?.finishSetup === 'function' ? deps.finishSetup : async () => null;
  const clearSideNotice = typeof deps?.clearSideNotice === 'function' ? deps.clearSideNotice : () => {};
  const clearCliNotice = typeof deps?.clearCliNotice === 'function' ? deps.clearCliNotice : () => {};
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const btn = (text, cls, on) => makeButton(doc, text, cls, on);
  const call = async (url, opts) => {
    try { return await fetchJson(url, opts); } catch {
      const changes = opts?.method && opts.method !== 'GET' && !opts.asks;
      return { ok: false, status: 0, data: { error: changes ? UNANSWERED : UNREACHABLE } };
    }
  };
  const S = { yourName: { value: '', saved: '', touched: false, shown: false, seeded: false }, nameWriting: false, step: stepId(step), saved: null, detect: null, answers: null, opened: null, loadError: '', tested: null, testing: false, testResults: [],
    detecting: false, detectLine: '', expanded: false, more: false, posture: null, team: null, teamHomes: [], teamSets: null,
    applying: false, early: [], job: null, results: new Map(), body: null, done: null, error: '', errField: null, pollT: null, pollFails: 0, passT: null,
    hadLogin: false, retryLogin: null, note: '', sharing: false,
    cpFlow: null, cpT: null, cpSeq: 0, cpBusy: false, cpWriting: false, cpSavedHost: '', cpSwitch: false, cpChecking: false, cpChecked: '', provSeq: 0,
    copilotModels: [], copilotModelsAsked: false,
    openaiModels: [], openaiKnown: [], openaiFinding: false, openaiLine: '',
    netJob: false, netRetry: null, netPending: null, netSaved: '',
    claudeChecking: false, claudeChecked: '',
    harnessFix: false, harnessMissing: false, modelQuery: '', openProvider: null, addProvider: false, rolesPick: null, rolesKept: null, limitsOpen: false,
    networkSeen: stepId(step) === 'network',
    picturesSaved: false, openRole: null,
    cpAsked: entry === 'fix' && stepId(step) === 'models', claudeKept: false,
    readyWait: false, ready: null, readyShown: false, readyHeld: false, applied: false, viaApply: false };

  const navButtons = GUIDE_STEPS.map((s) => {
    const b = btn(null, 'sg-nav-step', () => navTo(s.id)); b.dataset.step = s.id;
    const bar = el('span', 'sg-nav-bar'); bar.setAttribute('aria-hidden', 'true');
    b.append(bar, el('span', 'sg-nav-label', s.label));
    return b;
  });
  const nav = el('nav', 'sg-nav'); nav.setAttribute('aria-label', 'Setup steps'); nav.append(...navButtons);
  const title = el('h2', null); title.id = 'setup-title';
  const side = el('div', 'sg-title-side');
  const titleRow = el('div', 'sg-title-row'); titleRow.append(title, side);
  const sub = el('p', 'sg-sub');
  const head = el('div', 'card-head sg-head'); head.append(nav, titleRow, sub);
  const body = el('div', 'sg-body');
  const status = el('small', 'hint sg-status'); status.setAttribute('role', 'status');
  const end = el('div', 'sg-foot-end');
  const foot = el('div', 'confirm-actions sg-foot');
  const card = el('div', 'card setup-card sg-card'); card.append(head, body, foot);
  layoutDialog(card, { head: [head], foot: [foot] });
  const modal = el('div', 'viewer-modal confirm-modal setup-modal'); modal.id = 'setup-modal';
  modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-labelledby', 'setup-title');
  modal.append(card);
  card.addEventListener('input', () => { if (S.error || S.errField) { clearError(); paintFoot(); } });
  card.tabIndex = -1;
  modal.addEventListener('keydown', (e) => { trapTabKey(card, e); });
  function keepFocus() {
    if (closed || !modal.isConnected) return;
    const active = doc.activeElement;
    if (active && active !== doc.body && active.isConnected) return;
    const primary = foot.querySelector('.sg-primary:not([disabled])');
    const stops = focusables(card);
    (stops.find((n) => body.contains(n) && !n.classList.contains('info-tip')) || primary || stops[0] || card).focus({ preventScroll: true });
  }

  const opener = doc.activeElement; let closed = false;
  const win = doc.defaultView;
  const onFocus = () => { if (S.answers) copilotFlow().onFocus?.(); };
  function teardown(how, { applied = false, next } = {}) {
    if (closed) return; closed = true;
    timers.clearTimeout(S.pollT); timers.clearTimeout(S.cpT); timers.clearTimeout(S.passT);
    copilot?.dispose?.();
    win?.removeEventListener('focus', onFocus);
    guard.release(); modal.remove();
    if (opener?.isConnected) opener.focus?.();
    onClose(how, { applied, next, readyShown: S.readyShown, ...(S.readyWait ? { finishing: true } : {}) });
  }
  const onScreen = () => S.step === 'apply' || S.step === 'ready';
  const isDirty = () => !onScreen() && !S.retryLogin && !!S.answers && !!S.opened && JSON.stringify(S.answers) !== S.opened;
  const guard = guardModal(modal, { kind: 'form', close: () => teardown('later'), busy: () => S.applying || S.netJob || S.cpWriting, isDirty });
  async function cancel() {
    if (S.cpWriting) return;
    if (isDirty() && !(await askDiscard(doc))) return;
    if (!closed) guard.cancel();
  }

  let copilot = null;
  function copilotFlow() {
    copilot ||= createCopilotFlow({ doc, win, S, call, timers, isClosed: () => closed, paint, paintBody, paintFoot, load, rebase, followSavedCopilot,
      syncCopilotSignIn, cancelFlow: cancelCopilotFlow });
    return copilot;
  }
  function cancelCopilotFlow() {
    const pending = !!S.cpFlow || S.cpBusy;
    S.cpSeq++; timers.clearTimeout(S.cpT); S.cpT = null; S.cpFlow = null;
    return pending;
  }

  const idx = () => GUIDE_STEPS.findIndex((s) => s.id === S.step);
  const skipsNetwork = () => entry === 'first' && networkAnswered(S.answers, S.detect);
  const nextStep = () => GUIDE_STEPS[Math.min(idx() + 1, GUIDE_STEPS.length - 1)].id;
  const stepAfter = () => (S.step === 'welcome' && skipsNetwork() ? 'harness' : nextStep());
  const stepBefore = () => (S.step === 'harness' && skipsNetwork() ? 'welcome' : GUIDE_STEPS[Math.max(idx() - 1, 0)].id);
  function goTo(id, { row = null } = {}) { if (row || stepId(id) !== S.step) S.openProvider = row; S.step = stepId(id); if (S.step === 'network') S.networkSeen = true; clearError(); S.cpChecked = ''; paint(); }
  function moveTo(id, opts) {
    if (S.step === 'welcome' && S.yourName.shown && stepId(id) !== 'welcome') { void leaveWelcome(() => goTo(id, opts)); return; }
    goTo(id, opts);
  }
  const navLocked = () => S.applying || S.netJob || S.cpWriting || S.nameWriting || !!S.retryLogin || (S.step === 'apply' && (!S.done || S.readyWait));
  function navTo(id) {
    if (closed || navLocked()) return;
    if (S.step === 'ready' || (S.step === 'apply' && S.done?.ok)) { void backToGuide(id); return; }
    moveTo(id);
  }
  function focusStep(id) {
    if (closed || onScreen() || navLocked()) return;
    if (stepId(id) === 'models' && S.answers) { S.answers.access.copilot = true; S.cpAsked = true; }
    moveTo(id, { row: stepId(id) === 'models' ? 'copilot' : null });
  }

  function paint() { paintHead(); paintBody(); paintFoot(); keepFocus(); }
  const navHidden = (id) => id === 'network' && S.step !== 'network' && !S.networkSeen && !!S.answers && skipsNetwork();
  const tabOpts = () => ({ saved: S.saved, copilotAsked: S.cpAsked, kept: S.claudeKept });
  const readyInfo = () => readyState({ job: { results: S.results }, testRoles: S.body?.models ? S.body.models.testRoles !== false : true, missing: S.ready?.missing || [] });
  function paintHead() {
    const at = idx();
    const shown = navButtons.filter((b) => !navHidden(b.dataset.step)).length;
    nav.style.setProperty('--sg-steps', String(shown));
    navButtons.forEach((b, i) => {
      b.hidden = navHidden(b.dataset.step);
      b.dataset.state = at < 0 || i < at ? 'done' : i === at ? 'current' : 'todo';
      if (i === at) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
      b.disabled = navLocked();
    });
    const [t, s = ''] = S.step === 'ready' ? [readyInfo().title, readyInfo().sub]
      : S.step === 'apply' && S.done && !S.done.ok && !S.readyWait ? [S.done.lost ? MAY_RUN_TITLE : STOPPED_TITLE, TITLES.apply[1]] : TITLES[S.step] || TITLES.welcome;
    title.textContent = t;
    sub.textContent = s; sub.hidden = !s;
    side.replaceChildren();
    if (at >= 0) {
      if (S.step === 'roles' && S.answers) side.append(runHarnessTag(ctx));
      const tag = entry === 'team' ? (teamLabel || ENTRY_TAGS.team) : ENTRY_TAGS[entry];
      if (tag) side.append(el('span', 'badge grey sg-entry-tag', tag));
    }
    side.hidden = !side.children.length;
  }

  const focusKey = (n) => n?.dataset?.saField ? `field:${n.dataset.saField}`
    : n?.classList ? `${n.tagName}:${[...n.classList].filter((c) => c.startsWith('sg-')).join('.')}:${n.dataset.value || n.dataset.step || ''}` : null;
  function paintBody() {
    const scroller = body.parentElement; const same = S.paintedStep === S.step; S.paintedStep = S.step;
    const top = same && scroller ? scroller.scrollTop : 0;
    const active = doc.activeElement;
    if (!same) S.refocus = null; else if (active && body.contains(active) && active !== S.parked) S.refocus = focusKey(active);
    S.parked = null;
    paintStep();
    if (S.refocus) {
      const again = [...body.querySelectorAll('button, input, select, textarea, a[href]')].find((n) => focusKey(n) === S.refocus);
      if (again && !again.disabled) { again.focus({ preventScroll: true }); S.refocus = null; }
    }
    const before = doc.activeElement; keepFocus();
    if (S.refocus && doc.activeElement !== before) S.parked = doc.activeElement;
    if (scroller) scroller.scrollTop = top;
  }
  function paintStep() {
    body.replaceChildren(); body.dataset.step = S.step;
    if (S.loadError) {
      const li = el('li', 'sg-row'); const mark = el('span', 'badge red', S.loadError);
      li.append(mark, btn('Try again', 'btn btn-sm sg-reload', () => { void load(); }));
      const list = el('ul', 'sg-rows sg-load'); list.append(li); body.append(list);
      return;
    }
    if (!S.answers) {
      const li = el('li', 'sg-row'); const spin = el('span', 'mk-phase-spin'); spin.setAttribute('aria-hidden', 'true');
      li.append(spin, el('span', null, 'Loading your setup…'));
      const list = el('ul', 'sg-rows sg-load'); list.append(li); body.append(list);
      return;
    }
    if (S.netSaved && idx() > GUIDE_STEPS.findIndex((s) => s.id === 'network')) body.append(el('p', 'hint sg-net-saved', S.netSaved));
    if (S.step === 'models' && modelsTab(S.answers, null, tabOpts()).added) S.claudeKept = true;
    const node = PAINTERS[S.step]?.(ctx);
    if (node) body.append(node);
    markField(S.errField);
  }
  function markField(field) {
    if (!field) return;
    const input = [...body.querySelectorAll('[data-sa-field]')].find((n) => n.dataset.saField === field);
    if (input) { input.setAttribute('aria-invalid', 'true'); input.focus?.(); }
  }
  function clearError() {
    for (const n of body.querySelectorAll('[aria-invalid]')) n.removeAttribute('aria-invalid');
    S.error = ''; S.errField = null;
  }

  const setStatus = (text, err = false) => { status.className = `hint sg-status${err ? ' err' : ''}`; status.textContent = text || ''; };
  function paintFoot() {
    foot.replaceChildren(); end.replaceChildren(status);
    if (S.step === 'apply' || S.step === 'ready') { paintScreenFoot(); return; }
    if (S.applying || S.netJob) { foot.append(end); setStatus('Working…'); return; }
    if (S.netRetry && S.step === 'network') {
      const needPw = S.netRetry.login && !String(S.answers.network.password || '').trim();
      end.append(btn('Skip step', 'btn sg-second', () => { void skip(true); }), btn('Back', 'btn sg-back', () => goTo(stepBefore())));
      const again = btn('Retry', 'btn btn-primary sg-primary', () => applyNetwork(S.netRetry.body, S.netRetry));
      again.disabled = needPw; end.append(again); foot.append(end);
      setStatus(S.error || (needPw ? RETRY_PASSWORD : ''), !!S.error);
      return;
    }
    if (S.retryLogin && S.step === 'network') {
      const pw = String(S.answers.network.password || '').trim();
      end.append(btn('Back', 'btn sg-back', () => { S.retryLogin = null; S.answers.network.password = ''; goTo('apply'); }));
      const again = btn('Retry', 'btn btn-primary sg-primary', () => startApply(S.retryLogin, { login: true }));
      again.disabled = !pw; end.append(again); foot.append(end);
      setStatus(S.error || RETRY_PASSWORD, !!S.error);
      return;
    }
    const later = btn(entry === 'first' ? 'Skip all' : 'Cancel', 'btn sg-later', () => { if (entry === 'first' && S.step === 'welcome') void leaveWelcome(cancel); else void cancel(); });
    later.disabled = S.nameWriting;
    foot.append(later);
    const gate = S.answers ? nextGate(S.step, S.answers, gateCtx()) : { ok: false, reason: '' };
    const second = S.answers ? secondFor(gate) : null;
    if (second) {
      const b = btn(second, 'btn sg-second', () => { void skip(second === 'Skip step'); });
      b.disabled = copilotBusyOnModels();
      end.append(b);
    }
    if (S.step !== 'welcome') end.append(btn('Back', 'btn sg-back', () => goTo(stepBefore())));
    const label = S.step === 'welcome' ? 'Start' : S.step === 'review' ? (gate.finish ? 'Finish' : 'Apply') : 'Continue';
    const onPrimary = () => (S.step === 'welcome' ? leaveWelcome(() => goTo(stepAfter())) : S.step === 'network' ? nextFromNetwork() : S.step !== 'review' ? goTo(stepAfter()) : gate.finish ? finishNothing() : startApply(null));
    const primary = btn(label, 'btn btn-primary sg-primary', onPrimary);
    primary.disabled = !S.answers || !gate.ok || S.testing || S.nameWriting;
    end.append(primary); foot.append(end);
    setStatus(S.error || gate.reason, !!S.error);
  }
  function paintScreenFoot() {
    if (S.step === 'ready') {
      const firstRun = entry === 'first' && !!S.ready && !(S.ready.missing || []).includes('provider');
      if (S.viaApply && !firstRun) {
        const share = btn('Share as team setup', 'btn sg-second sg-share', () => { void shareDraft(); });
        share.disabled = S.sharing;
        end.append(share);
      } else if (entry === 'first') end.append(btn('Open Settings', 'btn sg-second sg-settings', () => openSettings()));
      end.append(btn('Back', 'btn sg-back', () => { void backToGuide('review'); }));
      end.append(btn('Finish', 'btn btn-primary sg-primary sg-finish', () => finishGuide()));
      foot.append(end);
      setStatus(S.error || S.note, !!S.error);
      return;
    }
    if (!S.done || S.readyWait) { foot.append(end); setStatus('Working…'); return; }
    if (S.readyHeld) {
      end.append(btn('Continue', 'btn btn-primary sg-primary sg-continue', () => { S.readyHeld = false; goTo('ready'); }));
      foot.append(end);
      setStatus(REFUSED_LINE);
      return;
    }
    foot.append(btn('Close', 'btn sg-close', () => teardown('later')));
    end.append(S.done.retry ? btn('Retry', 'btn btn-primary sg-primary sg-retry', () => retry(S.done.retry))
      : btn('Back to review', 'btn btn-primary sg-primary sg-back-review', () => goTo('review')));
    foot.append(end);
    setStatus(S.error || (S.done.retry ? KEPT_LINE : ''), !!S.error);
  }

  const pending = () => pendingCopilotModels(S.copilotModels);
  const gateCtx = () => ({ saved: S.saved, tested: S.tested, now: now(), detect: S.detect, entry, netSaved: savedAheadLine(),
    catalog: S.saved.catalog, copilotModels: S.copilotModels, openaiModels: S.openaiKnown });
  const savedBase = () => initialAnswers({ saved: S.saved, detect: S.detect, entry: 'rerun' });
  function secondFor(gate) {
    if (!SECOND_STEPS.includes(S.step)) return null;
    if (!gate.ok) return 'Skip step';
    return stepDiffers(S.step, S.saved, S.answers, savedBase(), gateCtx()) ? 'Use saved values' : null;
  }
  const copilotBusyOnModels = () => S.step === 'models' && S.cpBusy;
  async function skip(goOn) {
    if (copilotBusyOnModels()) return;
    if (S.netRetry && S.step === 'network') {
      S.netRetry = null; S.results = new Map(); S.answers.network.password = '';
      await load({ keepAnswers: true });
      if (closed) return;
    }
    const from = S.step;
    if (from === 'models') copilotFlow().cancel();
    resetStep(from, S.answers, savedBase(), { pending: S.copilotModels.length ? pending() : undefined, openaiModels: S.openaiKnown });
    clearError();
    if (goOn) goTo(nextStep()); else paint();
  }

  function edit(mutate, { untest = false, repaint = true } = {}) {
    if (!S.answers) return;
    mutate(S.answers);
    if (untest) { S.tested = null; timers.clearTimeout(S.passT); }
    syncImports(S.answers, S.copilotModels.length ? pending() : undefined);
    clearError();
    if (repaint) paint(); else paintFoot();
  }
  function set(patch, { repaint = true } = {}) { Object.assign(S, patch); if (repaint) paint(); else paintFoot(); }
  const savedAhead = () => ({ network: S.netSaved, models: cpSavedLine(), roles: S.picturesSaved ? 'Pictures saved.' : '' });
  const ctx = {
    doc, win, entry, S, fetchJson,
    edit, set, goTo: (id) => { if (!closed && !navLocked()) moveTo(id); }, repaint: () => paint(), savedAhead, tabOpts,
    flows: {
      testProxy, autoDetect, recheck, findOpenaiModels, savePictures, testPictures,
      share: () => shareDraft(), retryRoleTest, back: (id) => (closed || navLocked() ? undefined : backToGuide(id)), openSettings: () => openSettings(), finish: () => finishGuide(),
      start: () => foot.querySelector('.sg-primary')?.click(),
      get copilot() { return copilotFlow(); },
    },
  };

  const savedAheadLine = () => [S.netSaved, cpSavedLine()].filter(Boolean).join(' ');
  function finishNothing() {
    S.done = { ok: true, retry: null }; S.results = new Map(); S.step = 'apply'; clearError();
    void showReady(!!savedAheadLine(), false);
  }
  async function showReady(applied, viaApply) {
    S.applied = applied; S.viaApply = viaApply; S.readyWait = true; paint();
    let r = null;
    try { r = await finishSetup(); } catch { r = null; }
    if (closed) return;
    S.readyWait = false; S.ready = r && typeof r === 'object' ? r : null; S.readyShown = true;
    S.readyHeld = viaApply && !!S.done?.ok && [...S.results.values()].some((x) => x.state === 'refused');
    if (!S.readyHeld) S.step = 'ready';
    paint();
  }
  const finishGuide = () => teardown('done', { applied: S.applied, next: entry === 'first' ? '#chat' : undefined });
  const openSettings = () => teardown('done', { applied: S.applied, next: '#settings' });
  async function backToGuide(id) {
    S.done = null; S.job = null; S.results = new Map(); S.body = null; S.readyHeld = false; S.note = ''; S.retryLogin = null;
    S.step = stepId(id); if (S.step === 'network') S.networkSeen = true;
    const openRole = S.openRole; S.openRole = null;
    await load();
    if (closed) return;
    S.openRole = openRole;
    goTo(id);
  }

  async function shareDraft() {
    if (S.sharing) return;
    S.sharing = true; S.error = ''; S.note = 'Preparing the team setup…'; paintFoot(); refocusShare();
    const r = await call('/api/setup/team/draft', { method: 'POST', body: {}, asks: true });
    if (closed) return;
    S.sharing = false;
    if (!r.ok || typeof r.data?.text !== 'string') { S.note = ''; S.error = r.data?.error || "Couldn't prepare the team setup."; paintFoot(); refocusShare(); return; }
    const url = win.URL.createObjectURL(new win.Blob([r.data.text], { type: 'application/json' }));
    const a = el('a'); a.href = url; a.download = 'team-setup.json'; doc.body.append(a); a.click(); a.remove();
    // Why: Not 0: Firefox can cancel a download whose URL is revoked at once.
    win.setTimeout(() => win.URL.revokeObjectURL(url), 1000);
    const left = (r.data.warnings || []).filter((w) => w.startsWith('models.roles.')).map((w) => {
      const [path, why] = w.split(': '); return `${ROLE_LABELS[path.split('.').at(-1)] || path} (${why.replace(/(?:;| —) left out$/, '')})`;
    });
    S.note = `Saved team-setup.json. It has no network settings, model sources or keys.${left.length ? ` Left out: ${left.join(', ')}.` : ''}`;
    paintFoot();
    refocusShare();
  }
  function refocusShare() { if (!closed) foot.querySelector('.sg-share')?.focus(); }

  const nameInput = () => body.querySelector('[data-sa-field="yourName"]');
  function seedYourName() {
    const n = S.yourName;
    if (n.seeded) return;
    n.seeded = true;
    const savedName = S.saved?.settings?.displayName;
    if (typeof savedName === 'string' && savedName) { n.value = savedName; n.saved = savedName; return; }
    if (!n.shown) return;
    void call('/api/setup/git-name').then((r) => {
      const first = r.ok && typeof r.data?.name === 'string' ? r.data.name : '';
      if (closed || !first || n.touched || n.value) return;
      n.value = first;
      const input = nameInput();
      if (input) input.value = first;
    });
  }
  async function saveYourName() {
    const n = S.yourName;
    if (!n.shown) return { ok: true };
    const value = n.value.trim();
    if (value === n.saved) return { ok: true };
    if (value === '' && !n.touched) return { ok: true };
    const r = await call('/api/settings', { method: 'POST', body: { displayName: value } });
    if (r.ok) {
      n.saved = typeof r.data?.displayName === 'string' ? r.data.displayName : value;
      return { ok: true };
    }
    return { ok: false, message: refusalText(r.status, r.data) };
  }
  async function leaveWelcome(proceed) {
    if (S.cpWriting || S.nameWriting) return;
    const lock = (on) => { S.nameWriting = on; paintHead(); paintFoot(); };
    lock(true);
    const saved = await saveYourName();
    if (closed) return;
    lock(false);
    if (!saved.ok) {
      const input = nameInput();
      if (input) fieldError(input, saved.message);
      return;
    }
    await proceed();
  }

  async function load({ keepAnswers = false } = {}) {
    S.provSeq++;
    S.loadError = ''; if (!keepAnswers) S.error = ''; paint();
    const [settings, proxy, providers, cfg, detect, teamRes, posture, flagsRes, who] = await Promise.all(['/api/settings', '/api/proxy/status', '/api/providers', '/api/config', '/api/setup/detect', '/api/setup/team', '/api/security/posture', '/api/flags', '/api/whoami'].map((u) => call(u)));
    if (closed) return;
    S.posture = posture.ok ? posture.data : null;
    const bad = [settings, proxy, providers].find((r) => !r.ok);
    if (bad) { S.loadError = "Couldn't load your settings."; S.error = `${S.loadError} ${bad.data?.error || `HTTP ${bad.status}`}`; paint(); return; }
    S.saved = { settings: settings.data, proxy: proxy.data, providers: providers.data, catalog: Array.isArray(cfg.data?.models) ? cfg.data.models : [],
      flags: flagsRes.ok && Array.isArray(flagsRes.data?.flags) ? flagsRes.data.flags : [] };
    S.detect = detect.ok ? detect.data : null;
    S.yourName.shown = entry === 'first' && who.ok && ['local', 'operator'].includes(who.data?.source);
    seedYourName();
    const t = teamRes.ok ? teamRes.data : null;
    S.team = entry === 'team' ? (t?.homes || []).find((x) => x.home === teamHome) || null : (t?.file?.ok ? t.file : null);
    S.teamHomes = (t?.homes || []).filter((x) => x?.home && Array.isArray(x.keys) && x.keys.length);
    if (!keepAnswers || !S.answers) {
      const args = { saved: S.saved, detect: S.detect, entry, step, savedKeys: Array.isArray(t?.savedKeys) ? t.savedKeys : null };
      S.answers = initialAnswers({ ...args, team: S.team });
      S.teamSets = entry === 'first' && S.team ? { on: initialAnswers({ ...args, team: S.team }), off: initialAnswers({ ...args, team: undefined }) } : null;
      S.opened = JSON.stringify(S.answers);
    } else { followSavedCopilot(); syncCopilotSignIn(); }
    paint();
    guard.markClean();
  }

  const cpSavedLine = () => (S.cpSavedHost && copilotBlockHost(S.saved?.providers?.copilot) === S.cpSavedHost ? `GitHub Copilot is saved on ${S.cpSavedHost}.` : '');
  function rebase(access) {
    const base = JSON.parse(S.opened); Object.assign(base.access, access); S.opened = JSON.stringify(base);
  }
  function followSavedCopilot() {
    const base = JSON.parse(S.opened).access; const a = S.answers.access;
    if (a.copilotAccount !== base.copilotAccount || a.copilotHost !== base.copilotHost) return;
    const saved = savedCopilotAnswers(S.saved.providers);
    if (copilotAnswerHost(saved) !== copilotAnswerHost(a)) copilotFlow().cancel();
    Object.assign(a, saved); rebase(saved);
  }
  function syncCopilotSignIn() {
    const pv = S.saved?.providers;
    if (!S.answers || !pv) return false;
    const a = S.answers.access;
    const connected = copilotConnectedIn(pv); const login = pv.copilot?.login || '';
    const changed = a.copilotConnected !== connected || a.copilotLogin !== login;
    a.copilotConnected = connected; a.copilotLogin = login;
    if (changed) { S.copilotModels = []; S.copilotModelsAsked = false; }
    rebase({ copilotConnected: connected, copilotLogin: login });
    return changed;
  }

  async function recheck({ button = null } = {}) {
    if (S.claudeChecking) return false;
    S.claudeChecking = true;
    if (button) { button.disabled = true; button.textContent = 'Checking…'; } else paint();
    const r = await call('/api/setup/detect?recheck=1');
    S.claudeChecking = false;
    if (r.ok) {
      const engines = (r.data?.checks || []).find((c) => c.id === 'harnesses')?.facts?.engines || [];
      for (const e of engines) if (!(e.finding && (e.finding.state === 'cli' || e.finding.state === 'missing'))) clearCliNotice(e.name);
      if ((r.data?.checks || []).find((c) => c.id === 'wsl')?.state !== 'warn') clearSideNotice();
    }
    if (closed) return false;
    if (!r.ok) S.claudeChecked = `Couldn't check just now: ${r.data?.error || `HTTP ${r.status}`}`;
    else {
      S.detect = r.data;
      const ok = (S.detect?.checks || []).find((c) => c.id === 'claude')?.state === 'ok';
      S.claudeChecked = ok ? 'Checked just now: signed in.' : 'Checked just now: still not signed in.';
    }
    paint();
    return r.ok;
  }

  async function autoDetect() {
    const n = S.answers.network;
    S.detecting = true; S.detectLine = 'Looking at this machine\'s proxy settings…'; paint();
    const r = await call('/api/proxy/detect');
    if (closed) return;
    S.detecting = false;
    const d = r.ok ? r.data : null;
    if (d?.found) {
      S.tested = null; timers.clearTimeout(S.passT);
      n.host = d.host; n.port = String(d.port);
      if (Array.isArray(d.noProxy) && d.noProxy.length) n.noProxy = d.noProxy.join(', ');
    }
    S.detectLine = d?.line || "Couldn't read this machine's proxy settings.";
    paint();
  }

  const networkOnScreen = () => buildApplyBody({ ...S.saved, proxy: null }, S.answers).network || {};
  async function testProxy() {
    const n = S.answers.network; const key = proxyKey(n);
    S.testing = true; S.tested = null; S.error = ''; paint();
    const { networkProxy, login } = networkOnScreen();
    const r = await call('/api/proxy/test', { method: 'POST', body: { networkProxy, ...(login ? { login } : {}) }, asks: true });
    if (closed) return;
    S.testing = false;
    S.testResults = r.ok ? (r.data.results || []) : [];
    if (r.ok && r.data.ok && proxyKey(S.answers.network) === key) {
      S.tested = { key, at: now() };
      timers.clearTimeout(S.passT); S.passT = timers.setTimeout(() => { if (!closed) paintFoot(); }, TEST_PASS_MS);
    } else S.expanded = true;
    S.error = !r.ok ? (r.data.error || 'The test could not run') : r.data.ok || S.testResults.length ? '' : 'The test did not pass. Check the values and test again.';
    paint();
  }

  async function findOpenaiModels() {
    const a = S.answers.access;
    if (S.openaiFinding) return null;
    S.openaiFinding = true; S.openaiLine = ''; paint();
    const key = String(a.openaiKey || '').trim();
    const r = await call(`/api/providers/openai/models?baseUrl=${encodeURIComponent(String(a.openaiUrl || '').trim())}`,
      key ? { headers: { 'x-worca-endpoint-key': key } } : undefined);
    if (closed) return r;
    S.openaiFinding = false;
    if (r.ok && Array.isArray(r.data?.models)) { S.openaiModels = r.data.models; knowOpenai(r.data.models); }
    else { S.openaiModels = []; S.openaiLine = r.data?.error || `HTTP ${r.status}`; }
    paint();
    return r;
  }
  function knowOpenai(rows) {
    const listed = rows.filter((m) => m?.id);
    const moved = new Map();
    for (const m of listed) {
      const before = S.openaiKnown.find((x) => x.id === m.id);
      if (before && (S.answers.access.openaiImportModels || []).includes(m.id) && (before.catalogId || before.id) !== (m.catalogId || m.id)) moved.set(before.catalogId || before.id, m.catalogId || m.id);
    }
    S.openaiKnown = [...listed, ...S.openaiKnown.filter((x) => !listed.some((m) => m.id === x.id))];
    if (!moved.size) return;
    const m = S.answers.models;
    for (const v of [...Object.values(m.modelRoles || {}).flatMap((h) => Object.values(h || {})), m.askModel]) if (v?.model && moved.has(v.model)) v.model = moved.get(v.model);
  }
  async function savePictures(patch) {
    const r = await call('/api/providers/images', { method: 'PATCH', body: patch });
    if (closed) return r;
    if (r.ok && isObj(r.data)) { S.provSeq++; S.saved.providers = r.data; S.picturesSaved = true; }
    paint();
    return r;
  }
  function testPictures(patch) { return call('/api/images/test', { method: 'POST', body: patch, asks: true }); }

  function nextFromNetwork() {
    const net = buildApplyBody(S.saved, S.answers).network;
    if (!net) { goTo(nextStep()); return; }
    void applyNetwork({ network: net });
  }
  async function applyNetwork(netBody, retry = null) {
    if (S.applying || closed) return;
    let post = retry ? { ...netBody, fromStep: retry.fromStep } : netBody;
    if (retry?.login) post = { ...post, network: { ...post.network, login: networkOnScreen().login || null } };
    S.applying = true; S.netJob = true; S.job = null; S.done = null; S.early = []; clearError(); S.pollFails = 0;
    S.results = new Map(); card.dataset.fbState = 'busy'; paint();
    const r = await call('/api/setup/apply', { method: 'POST', body: post });
    const hadLogin = !!post.network?.login;
    post = null;
    if (closed) return;
    S.applying = false;
    if (r.status === 202) {
      S.answers.network.password = '';
      const kept = { network: { ...netBody.network } }; delete kept.network.login;
      S.netRetry = null; S.netPending = { body: kept, login: hadLogin };
      attach(r.data.id, r.data.steps || []); return;
    }
    S.netJob = false; delete card.dataset.fbState; S.early = [];
    if (r.status === 400) {
      if (r.data.code === 'UNTESTED') S.tested = null;
      S.error = r.data.error || 'Check this value.'; S.errField = r.data.field || null;
      paint(); return;
    }
    if (r.status === 409 && r.data.code === 'SETTINGS_CHANGED') { await load({ keepAnswers: true }); if (closed) return; }
    S.error = r.data.error || `HTTP ${r.status}`; paint();
  }
  async function finishNetwork(done) {
    const failed = [...S.results.values()].find((x) => x.state === 'failed');
    const pend = S.netPending; S.netPending = null; S.job = null; S.done = null;
    if (done.ok) {
      S.results = new Map();
      await load({ keepAnswers: true });
      if (closed) return;
      S.netJob = false; S.netSaved = networkSavedLine(S.answers.network);
      goTo(nextStep());
      return;
    }
    S.netJob = false;
    S.netRetry = done.retry ? { fromStep: done.retry, body: pend.body, login: pend.login && LOGIN_RETRY_STEPS.includes(done.retry) } : null;
    if (!S.netRetry) { S.results = new Map(); await load({ keepAnswers: true }); if (closed) return; }
    paint();
    S.error = failed?.line || S.error || 'The network settings were not applied.'; paintFoot();
  }

  function scrubSecrets() {
    S.answers.network.password = ''; S.answers.access.openaiKey = ''; S.answers.access.anthropicKey = '';
    if (S.body?.network) { delete S.body.network.login; if (!Object.keys(S.body.network).length) delete S.body.network; }
    for (const name of ['openai', 'anthropic']) {
      const p = S.body?.access?.[name];
      if (p) { delete p.apiKey; if (!Object.keys(p).length) delete S.body.access[name]; }
    }
    if (S.body?.access && !Object.keys(S.body.access).length) delete S.body.access;
  }

  function retry(fromStep) {
    if (S.hadLogin && LOGIN_RETRY_STEPS.includes(fromStep)) {
      S.retryLogin = fromStep; S.answers.network.password = ''; S.expanded = true; goTo('network'); return;
    }
    void startApply(fromStep);
  }

  function retryRoleTest(id) {
    if (S.applying || closed) return;
    const ready = { done: S.done, results: S.results };
    S.done = null; S.results = new Map(); S.readyHeld = false;
    goTo('apply');
    void startApply(id, { ready });
  }

  async function startApply(fromStep, { login: withLogin = false, ready = null } = {}) {
    if (S.applying || closed) return;
    if (!fromStep) { S.body = buildApplyBody(S.saved, S.answers); S.hadLogin = !!S.body.network?.login; }
    let post = fromStep ? { ...S.body, fromStep } : S.body;
    if (withLogin) {
      const n = S.answers.network;
      post = { ...post, network: { ...(S.body.network || {}), login: { domain: n.domain.trim(), user: n.user.trim(), password: n.password } } };
    }
    S.applying = true; S.job = null; S.done = null; S.early = []; S.error = ''; S.pollFails = 0; S.readyHeld = false;
    card.dataset.fbState = 'busy'; paintHead(); paintFoot();
    const r = await call('/api/setup/apply', { method: 'POST', body: post });
    post = null;
    if (closed) return;
    S.applying = false;
    if (r.status === 202) { S.retryLogin = null; scrubSecrets(); attach(r.data.id, r.data.steps || []); return; }
    if (r.status === 409 && r.data.code === 'SETUP_RUNNING') { S.retryLogin = null; attach(r.data.id, [], { pollNow: true }); return; }
    delete card.dataset.fbState; S.early = [];
    if (r.status === 400) {
      if (r.data.code === 'UNTESTED') S.tested = null;
      if (r.data.code === 'COPILOT_HOST_MOVE') { S.retryLogin = null; await load({ keepAnswers: true }); if (closed) return; }
      goTo(stepOfField(r.data.field));
      S.error = r.data.error || 'Check this value.'; S.errField = r.data.field || null;
      paintFoot(); markField(S.errField); return;
    }
    if (r.status === 409 && r.data.code === 'SETTINGS_CHANGED') {
      S.retryLogin = null; await load({ keepAnswers: true }); goTo('review');
      S.error = r.data.error || 'Your settings changed elsewhere. Check the rows again.'; paintFoot(); return;
    }
    if (ready && S.step === 'apply') { S.done = ready.done; S.results = ready.results; goTo('ready'); S.error = r.data.error || `HTTP ${r.status}`; paintFoot(); return; }
    if (S.step === 'apply') S.done = { ok: false, retry: fromStep || null, lost: r.status === 0 };
    paintHead();
    S.error = r.data.error || `HTTP ${r.status}`; paintFoot();
  }
  function attach(id, steps, { pollNow = false } = {}) {
    S.job = id; S.done = null; S.results = new Map(steps.map((s) => [s.id, { ...s, state: 'pending' }]));
    if (S.netJob) paint(); else goTo('apply');
    const early = S.early; S.early = [];
    for (const m of early) onFrame(m);
    if (!S.done) schedulePoll(pollNow ? 0 : 2000);
  }
  function paintResult(res) {
    if (!S.results.has(res.id)) S.results.set(res.id, res);
    else S.results.set(res.id, { ...S.results.get(res.id), ...res });
  }
  function finish(done) {
    S.done = { ok: done.ok === true, retry: done.retry || null, lost: done.lost === true }; delete card.dataset.fbState;
    timers.clearTimeout(S.pollT);
    if (S.netJob) { void finishNetwork(S.done); return; }
    if (S.done.ok || onlyRoleTestsFailed(S.results)) void showReady(true, true); else paint();
  }
  function schedulePoll(ms = 2000) {
    timers.clearTimeout(S.pollT);
    S.pollT = timers.setTimeout(async () => {
      if (closed || S.done || !S.job) return;
      const job = S.job;
      const r = await call(`/api/setup/apply/${encodeURIComponent(job)}`);
      if (closed || S.done || S.job !== job) return;
      if (r.ok) { S.pollFails = 0; for (const res of r.data.results || []) paintResult(res); if (r.data.done) { finish(r.data); return; } paintBody(); } else if (++S.pollFails >= 5) { S.error = LOST; finish({ ok: false, retry: null, lost: r.status === 0 }); return; }
      schedulePoll();
    }, ms);
  }
  function onFrame(msg) {
    if (closed || !msg || msg.type !== 'setup-apply') return;
    if (!S.job) { if (S.applying && S.early.length < 200) S.early.push(msg); return; }
    if (msg.id !== S.job || S.done) return;
    if (msg.result) { paintResult(msg.result); paintBody(); }
    if (msg.done) finish(msg);
  }

  doc.body.append(modal);
  guard.opened();
  win?.addEventListener('focus', onFocus);
  void load();
  return { onFrame, goTo: focusStep, close: () => teardown('later'), _testing: { state: () => S } };
}

