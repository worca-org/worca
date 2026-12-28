import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { cardAlert, notify, withButton } from '../feedback.mjs';
import { renderProvidersTab, toggleProviderRow } from './providers-tab.mjs';
import { providerModelCounts } from './provider-state.mjs';
import { focusTwin } from './focus-twin.mjs';
import { PROVIDER_LABELS } from '../../../src/shared/connections.mjs';
import { isMaskedEcho } from '../../../src/shared/is.mjs';
import {
  applyImagesPreset, collectImagesRow, collectOpenRouterRow, collectProviderRow, collectSoundRow, collectSpeechRow, formatSpeechBytes,
  imagesRowProblem, showImagesSaveError, showImagesTest, syncCopilotHostField,
} from '../bridge-view.mjs';
import { reportStatus } from '../page-util.mjs';
import { failedTitle } from '../action-errors.mjs';

const PV_FIELDS = 'input, select';
const pvValue = (c) => (c.type === 'checkbox' ? String(c.checked) : c.value);
const pvFieldKey = (c) => [c.className, c.dataset.provider || '', c.dataset.kind || '', c.dataset.field || ''].join('|');
const pvFocusKey = (c) => `${c.closest('.mv-pv-card[data-row]')?.dataset.row || ''}|${pvFieldKey(c)}`;
const isImagesModel = (c) => c.matches('.mv-im-model-pick, .mv-im-model');

function stampProviderFields(scope) {
  for (const c of scope.querySelectorAll(PV_FIELDS)) c.dataset.drawn = pvValue(c);
}

function stampSentFields(row, sent) {
  for (const c of row.querySelectorAll(PV_FIELDS)) {
    const drawn = isMaskedEcho(c.value) ? c.value : sent.get(pvFieldKey(c));
    if (drawn !== undefined) c.dataset.drawn = drawn;
  }
}

function providerEdits(root) {
  const edits = [];
  for (const item of root.querySelectorAll('.mv-pv-card[data-row]')) {
    const service = item.querySelector('.mv-im-service');
    const moved = !!service && service.dataset.drawn !== pvValue(service);
    for (const c of item.querySelectorAll(PV_FIELDS)) {
      if (c.dataset.drawn === pvValue(c) && !(moved && c.dataset.field !== 'apiKey')) continue;
      edits.push({ row: item.dataset.row, key: isImagesModel(c) ? 'model' : pvFieldKey(c), value: pvValue(c), lead: c.matches('.mv-im-service, .mv-sp-engine') });
    }
  }
  return edits;
}

function restoreImagesModel(item, value) {
  if (!item.querySelector('.mv-im-model-pick')) item.querySelector('.mv-im-model-list')?.click();
  const pick = item.querySelector('.mv-im-model-pick');
  if (pick && value !== '__other__' && [...pick.options].some((o) => o.value === value)) { pick.value = value; return; }
  if (pick) { pick.value = '__other__'; pick.dispatchEvent(new window.Event('change', { bubbles: true })); }
  const typed = item.querySelector('.mv-im-model');
  if (typed) typed.value = value === '__other__' ? '' : value;
}

function restoreProviderEdits(root, edits) {
  if (!edits.length) return;
  const focused = document.activeElement;
  for (const e of [...edits.filter((x) => x.lead), ...edits.filter((x) => !x.lead)]) {
    const item = [...root.querySelectorAll('.mv-pv-card[data-row]')].find((r) => r.dataset.row === e.row);
    if (!item) continue;
    if (e.key === 'model') { restoreImagesModel(item, e.value); continue; }
    const c = [...item.querySelectorAll(PV_FIELDS)].find((n) => pvFieldKey(n) === e.key);
    if (!c) continue;
    if (c.type === 'checkbox') c.checked = e.value === 'true';
    else c.value = e.value;
    if (e.lead) c.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  const now = document.activeElement;
  if (now !== focused && root.contains(now)) {
    if (focused && focused !== document.body && focused.isConnected) focused.focus();
    else now.blur();
  }
}

const COPILOT_ACCOUNT_LABELS = { individual: 'Individual', business: 'Business', enterprise: 'Enterprise', 'ghe-com': 'GHE.com tenant' };

function copilotHostLabel(c) {
  return (c && c.githubHost) || (c && c.accountType === 'ghe-com' ? 'your GHE.com tenant' : 'github.com');
}

function providerFixHint(why, name) {
  const w = String(why).toLowerCase();
  if (w.includes('authentication failed')) return '. Check the API key, then Save.';
  if (w.includes('no api key configured')) return name === 'openrouter' ? '. Set a key above, then Save.' : '. Set a key above, or point the base URL at a local server (no key needed).';
  if (w.includes('${var} is not set')) return '. Set that variable in the shell that starts Worca, then restart it.';
  if (w.includes('unreachable')) return '. Is the server running, and is the base URL right?';
  if (w.includes('endpoint answered 404')) return '. The base URL usually ends in /v1.';
  return '';
}

export function createProvidersController({ host: el, deps }) {
  const {
    currentView, refreshFreeDaily, currentModelsTab, setModelsMsg, renderModelsViewBody, refreshModelsEverywhere,
    confirmModal, testFlow, openAddFromProviders,
  } = deps;

  let providersDrawnKey = '';

  function setProvidersMsg(text, kind) {
    reportStatus(el.providersMsg, 'form-msg', text, kind);
  }

  function providerCounts() {
    const d = deps.mvState.data;
    return providerModelCounts([...(d?.models || []), ...(d?.plugin || []), ...(d?.policy || [])], deps.mvState.providers);
  }

  function providersKey(counts) {
    return JSON.stringify([deps.mvState.providers, deps.mvState.signIn, counts]);
  }

  let copilotSignInStarting = false;

  function syncCopilotSignInButton() {
    const b = providerRoot()?.querySelector('.mv-cp-signin');
    if (!b) return;
    b.disabled = copilotSignInStarting;
    if (copilotSignInStarting) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
  }

  function renderProvidersViewBody() {
    if (!el.providersList) return;
    const refocus = focusTwin(el.providersList, pvFocusKey);
    if (!deps.mvState.providers) { providersDrawnKey = ''; el.providersList.replaceChildren(); return; }
    const counts = providerCounts();
    const edits = providerEdits(el.providersList);
    el.providersList.replaceChildren(renderProvidersTab(deps.mvState.providers, { signIn: deps.mvState.signIn, open: deps.mvState.pvOpen, counts }));
    stampProviderFields(el.providersList);
    restoreProviderEdits(el.providersList, edits);
    syncCopilotHostField(el.providersList);
    syncCopilotSignInButton();
    refocus();
    providersDrawnKey = providersKey(counts);
    refreshFreeDaily({ force: true });
  }

  function paintProvidersTab() {
    if (currentModelsTab() !== 'providers') return;
    if (providersKey(providerCounts()) === providersDrawnKey) return;
    renderProvidersViewBody();
  }

  function setTabMsg(text, kind) {
    if (currentModelsTab() === 'providers') setProvidersMsg(text, kind);
    else setModelsMsg(text, kind);
  }

  function repaintProviders() {
    if (currentModelsTab() === 'providers') renderProvidersViewBody();
    else if (currentView() === 'models') renderModelsViewBody();
  }

  function providerRoot() { return el.providersList; }

  function providerAlert(name, title, detail) {
    const row = providerRoot()?.querySelector(`.mv-pv-row[data-provider="${name}"]`);
    if (!row) return;
    if (title) { deps.mvState.pvOpen[name] = true; toggleProviderRow(providerRoot(), name, true); }
    cardAlert(row.closest('.mv-pv-card') || row, title ? { title, detail } : null);
  }

  function providerItem(name) {
    return [...(providerRoot()?.querySelectorAll('.mv-pv-card[data-row]') || [])].find((r) => r.dataset.row === name) || null;
  }

  function setProviderMsg(name, text, err, title = 'Something went wrong') {
    const root = providerRoot();
    const row = root && root.querySelector(`.mv-pv-row[data-provider="${name}"] .mv-pv-msg`);
    if (err) { providerAlert(name, title, text); if (row) row.textContent = ''; return; }
    if (!text) providerAlert(name, null);
    if (!row) return;
    row.textContent = text || '';
    row.className = 'hint mv-pv-msg';
    row.removeAttribute('role');
  }

  async function reloadProviders() {
    const { ok, data } = await jsonResult('GET', '/api/providers');
    if (ok) deps.mvState.providers = data;
    return ok;
  }

  let copilotPollTimer = null;
  function stopCopilotPoll() { if (copilotPollTimer) { clearTimeout(copilotPollTimer); copilotPollTimer = null; } }

  function copilotRowEdited() {
    const root = providerRoot();
    return !!root && providerEdits(root).some((e) => e.row === 'copilot');
  }

  async function copilotSignInFlow(btn = null) {
    if (copilotSignInStarting) return;
    copilotSignInStarting = true;
    syncCopilotSignInButton();
    try { await startCopilotSignIn(btn); } finally { copilotSignInStarting = false; syncCopilotSignInButton(); }
  }

  async function startCopilotSignIn(btn) {
    if (copilotRowEdited() && !(await copilotSaveFlow(btn))) return;
    try {
      const flow = await jsonFetch('POST', '/api/providers/copilot/login');
      deps.mvState.signIn = { ...flow, status: `Waiting for approval on ${flow.host || 'github.com'}…` };
      repaintProviders();
      const poll = async () => {
        if (!deps.mvState.signIn || deps.mvState.signIn.deviceCode !== flow.deviceCode) return;
        const { status: answered, data: j } = await jsonResult('POST', `/api/providers/copilot/login/${encodeURIComponent(flow.deviceCode)}`);
        if (!answered) { copilotPollTimer = setTimeout(poll, 8000); return; }
        if (!deps.mvState.signIn || deps.mvState.signIn.deviceCode !== flow.deviceCode) return;
        if (j.ok) {
          deps.mvState.signIn = null;
          setTabMsg(`Connected to GitHub Copilot${j.login ? ` as @${j.login}` : ''}.`, 'ok');
          await reloadProviders();
          deps.mvState.copilotModels = [];
          await refreshModelsEverywhere();
          return;
        }
        if (j.error) {
          deps.mvState.signIn = { ...deps.mvState.signIn, error: j.error };
          repaintProviders();
          return;
        }
        const status = providerRoot()?.querySelector('.mv-cp-status');
        if (status) status.textContent = `Waiting for approval on ${flow.host || 'github.com'}…`;
        copilotPollTimer = setTimeout(poll, Math.max(3, Number(j.interval) || flow.interval || 5) * 1000);
      };
      copilotPollTimer = setTimeout(poll, Math.max(3, Number(flow.interval) || 5) * 1000);
    } catch (e) {
      setProviderMsg('copilot', e.message, true, failedTitle(e.status, 'Sign-in did not start', 'Sign-in may not have started'));
    }
  }

  async function copilotSignOutFlow() {
    const ok = await confirmModal({ title: 'Sign out of GitHub Copilot?', message: 'Models bridged through Copilot stop working until you sign in again. Runs that already use one fail at their next spawn.', confirmLabel: 'Sign out', danger: true });
    if (!ok) return;
    try {
      deps.mvState.providers = await jsonFetch('POST', '/api/providers/copilot/logout');
      deps.mvState.copilotModels = [];
      setTabMsg('Signed out of GitHub Copilot.', 'ok');
      await refreshModelsEverywhere();
    } catch (e) {
      setProviderMsg('copilot', e.message, true, failedTitle(e.status, 'Not signed out', 'You may still be signed in'));
    }
  }

  const rowValues = (name) => new Map([...(providerItem(name)?.querySelectorAll(PV_FIELDS) || [])].map((c) => [pvFieldKey(c), pvValue(c)]));

  async function patchProviderFlow(name, body, { btn = null, onError = null, sent = rowValues(name) } = {}) {
    setProviderMsg(name, '');
    const wasConnected = name === 'copilot' && !!(deps.mvState.providers && deps.mvState.providers.copilot && deps.mvState.providers.copilot.connected);
    const r = await withButton(btn, async () => {
      const { ok, status, data } = await jsonResult('PATCH', `/api/providers/${encodeURIComponent(name)}`, body);
      if (!ok) return { ok: false, error: refusalText(status, data), code: data.code, status };
      deps.mvState.providers = data;
      const saved = providerItem(name);
      if (saved) stampSentFields(saved, sent);
      repaintProviders();
      await refreshModelsEverywhere();
      return { ok: true };
    }, { done: 'Saved' });
    if (r.skipped) return false;
    if (!r.ok) {
      if (onError) onError(r.error, r.code, r.status);
      else setProviderMsg(name, r.error, true, failedTitle(r.status));
      return false;
    }
    if (wasConnected && !(deps.mvState.providers.copilot && deps.mvState.providers.copilot.connected)) {
      setProviderMsg('copilot', `Signed out: sign in again on ${copilotHostLabel(deps.mvState.providers.copilot)}.`);
    }
    if (btn && !btn.isConnected) {
      const cls = ['mv-sp-save', 'mv-im-save', 'mv-so-save'].find((c) => btn.classList.contains(c)) || 'mv-pv-save';
      const next = providerRoot()?.querySelector(`.mv-pv-row[data-provider="${name}"] .${cls}`);
      if (next) await withButton(next, () => undefined, { done: 'Saved' });
    }
    return true;
  }

  function confirmCopilotHostSwitch(c, toLabel) {
    return confirmModal({
      title: `Switch to ${toLabel}?`,
      message: `Switch to ${toLabel}? This signs you out of GitHub Copilot${c.login ? ` (@${c.login})` : ''}, because the sign-in belongs to ${copilotHostLabel(c)}.`,
      confirmLabel: 'Switch and sign out', danger: true,
    });
  }

  async function copilotSaveFlow(btn, again = false) {
    const body = collectProviderRow(providerRoot(), 'copilot');
    if (!body) return false;
    const sent = rowValues('copilot');
    const c = (deps.mvState.providers && deps.mvState.providers.copilot) || {};
    const toHost = body.accountType === 'ghe-com'
      ? String(body.enterpriseHost || '').toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '')
      : 'github.com';
    const hostOf = (p) => p.githubHost || (p.accountType === 'ghe-com' ? null : 'github.com');
    const label = body.accountType === 'ghe-com' ? (toHost || 'the new host') : (COPILOT_ACCOUNT_LABELS[body.accountType] || body.accountType);
    const unchecked = () => { setProviderMsg('copilot', "Couldn't check the GitHub Copilot sign-in.", true, 'Not saved'); return false; };
    let agreedSignOut = null;
    for (let asked = c; asked.connected && toHost !== hostOf(asked);) {
      if (!(await confirmCopilotHostSwitch(asked, label))) return false;
      agreedSignOut = { host: hostOf(asked), login: asked.login || '' };
      if (!(await reloadProviders())) return unchecked();
      const now = (deps.mvState.providers && deps.mvState.providers.copilot) || {};
      if (now.login === asked.login && hostOf(now) === hostOf(asked)) break;
      asked = now;
    }
    let changed = false;
    const saved = await patchProviderFlow('copilot', { ...body, agreedSignOut }, { btn, sent, onError: (message, code, status) => {
      if (code === 'COPILOT_SIGN_IN_CHANGED' && !again) changed = true;
      else setProviderMsg('copilot', message, true, failedTitle(status));
    } });
    if (!changed) return saved;
    return (await reloadProviders()) ? copilotSaveFlow(btn, true) : unchecked();
  }

  async function clearSpeechCacheFlow(btn) {
    const bytes = (deps.mvState.providers && deps.mvState.providers.speech && deps.mvState.providers.speech.cacheBytes) || 0;
    const ok = await confirmModal({
      title: 'Remove speech models?',
      message: `Frees ${formatSpeechBytes(bytes)}. Voice keeps working: the next time you use the mic, the models download again.`,
      confirmLabel: 'Remove', cancelLabel: 'Keep', danger: true,
    });
    if (!ok) return;
    btn.disabled = true;
    try {
      const data = await jsonFetch('DELETE', '/api/speech/cache');
      deps.mvState.providers = data.providers;
      repaintProviders();
      notify({ tone: 'ok', title: 'Speech models removed', detail: `Freed ${formatSpeechBytes(data.removed)}.` });
    } catch (e) {
      setProviderMsg('speech', e.message, true, failedTitle(e.status, 'Speech models not removed', 'The speech models may still be there'));
      btn.disabled = false;
    }
  }

  async function testSpeechFlow(btn) {
    const kind = btn.dataset.kind;
    const typed = (collectSpeechRow(providerRoot()) || {})[kind] || {};
    const what = kind === 'stt' ? 'Speech-to-text' : 'Text-to-speech';
    setProviderMsg('speech', '');
    await testFlow(btn, '/api/providers/speech/test', { kind, ...typed }, {
      ok: (data) => notify({ tone: 'ok', key: `speech-test-${kind}`, title: `${what} works`, detail: data.detail ? `${data.detail}.` : '' }),
      fail: (why) => setProviderMsg('speech', why, true, `${what} test failed`),
    });
  }

  async function testImagesFlow(btn) {
    const typed = collectImagesRow(providerRoot()) || {};
    setProviderMsg('images', '');
    await testFlow(btn, '/api/images/test', typed, {
      ok: (data) => showImagesTest(providerRoot(), data),
      fail: (why) => showImagesTest(providerRoot(), { ok: false, message: why }),
    });
  }

  async function testSoundFlow(btn) {
    const typed = collectSoundRow(providerRoot()) || {};
    setProviderMsg('sound', '');
    const say = (cls, text) => {
      const line = providerRoot()?.querySelector('.mv-pv-row[data-provider="sound"] .mv-so-result');
      if (!line) return;
      line.hidden = false;
      line.className = cls;
      line.textContent = text;
    };
    await testFlow(btn, '/api/providers/sound/test', typed, {
      ok: (data) => say('hint mv-so-result', `Key works · ${data.voices} voices`),
      fail: (why) => say('hint err mv-so-result', why),
    });
  }

  async function testProviderFlow(btn) {
    const name = btn.dataset.provider;
    const typed = (name === 'copilot' ? null : collectProviderRow(providerRoot(), name)) || {};
    const label = name === 'openrouter' ? 'OpenRouter' : PROVIDER_LABELS[name] || name;
    setProviderMsg(name, '');
    const where = () => typed.baseUrl || (deps.mvState.providers && deps.mvState.providers[name] && deps.mvState.providers[name].baseUrl) || '';
    await testFlow(btn, `/api/providers/${encodeURIComponent(name)}/test`,
      { ...(typed.baseUrl ? { baseUrl: typed.baseUrl } : {}), ...(typed.apiKey !== undefined ? { apiKey: typed.apiKey } : {}) }, {
        done: 'Connected',
        ok: (data) => {
          const models = data.models != null ? ` with ${data.models} model${data.models === 1 ? '' : 's'}` : '';
          const detail = `${where() || label} answered${models}.${data.detail ? ` Key: ${data.detail}.` : ''}${hasUnsavedProviderEdits(name, typed) ? ' Press Save to keep these settings.' : ''}`;
          notify({ tone: 'ok', key: `provider-test-${name}`, title: `${label} connected`, detail });
        },
        fail: (why, { status }) => setProviderMsg(name, status ? `${where() ? `${where()}: ` : ''}${why}${providerFixHint(why, name)}` : why,
          true, `${label}: connection failed`),
      });
  }

  function hasUnsavedProviderEdits(name, typed) {
    const cur = (deps.mvState.providers && deps.mvState.providers[name]) || {};
    if (typed.apiKey !== undefined) return true;
    return !!(typed.baseUrl && typed.baseUrl.replace(/\/+$/, '') !== String(cur.baseUrl || '').replace(/\/+$/, ''));
  }

  async function refreshCopilotQuotaFlow(btn) {
    btn.disabled = true;
    try {
      const data = await jsonFetch('GET', '/api/providers?quota=1');
      deps.mvState.providers = data;
      repaintProviders();
      if (!data.copilot?.quota) setProviderMsg('copilot', 'GitHub reported no premium-request quota for this account.');
    } catch (e) {
      setProviderMsg('copilot', e.message, true, 'Usage not refreshed');
    } finally {
      btn.disabled = false;
    }
  }

  function wire() {
    if (el.providersList) {
      el.providersList.addEventListener('click', (ev) => {
        const t = ev.target.closest('button');
        if (!t) return;
        if (t.classList.contains('mdl-fold')) {
          const row = t.closest('.mv-pv-card[data-row]')?.dataset.row;
          if (row) deps.mvState.pvOpen[row] = toggleProviderRow(providerRoot(), row);
        } else if (t.classList.contains('mv-cp-signin')) copilotSignInFlow(t);
        else if (t.classList.contains('mv-cp-cancel')) { stopCopilotPoll(); deps.mvState.signIn = null; renderProvidersViewBody(); }
        else if (t.classList.contains('mv-cp-signout')) copilotSignOutFlow();
        else if (t.classList.contains('mv-cp-fetch-models')) openAddFromProviders({ step: 2, provider: 'copilot' });
        else if (t.classList.contains('mv-cp-quota-refresh')) refreshCopilotQuotaFlow(t);
        else if (t.classList.contains('mv-pv-save') && t.dataset.provider === 'openrouter') {
          const body = collectOpenRouterRow(t.closest('.mv-or-row'));
          if (body) patchProviderFlow('openrouter', body, { btn: t });
        } else if (t.classList.contains('mv-pv-save') && t.dataset.provider === 'copilot') copilotSaveFlow(t);
        else if (t.classList.contains('mv-pv-save')) {
          const body = collectProviderRow(providerRoot(), t.dataset.provider);
          if (body) patchProviderFlow(t.dataset.provider, body, { btn: t });
        } else if (t.classList.contains('mv-pv-test')) testProviderFlow(t);
        else if (t.classList.contains('mv-sp-save')) {
          const body = collectSpeechRow(providerRoot());
          if (body) patchProviderFlow('speech', body, { btn: t });
        } else if (t.classList.contains('mv-sp-test')) testSpeechFlow(t);
        else if (t.classList.contains('mv-im-save')) {
          const problem = imagesRowProblem(providerRoot());
          if (problem) showImagesSaveError(providerRoot(), problem);
          else patchProviderFlow('images', collectImagesRow(providerRoot()), { btn: t, onError: (msg) => showImagesSaveError(providerRoot(), msg) });
        }
        else if (t.classList.contains('mv-im-test')) testImagesFlow(t);
        else if (t.classList.contains('mv-so-save')) patchProviderFlow('sound', collectSoundRow(providerRoot()), { btn: t });
        else if (t.classList.contains('mv-so-test')) testSoundFlow(t);
        else if (t.classList.contains('mv-sp-clear')) clearSpeechCacheFlow(t);
        else if (t.classList.contains('mv-or-browse')) openAddFromProviders({ step: 2, provider: 'openrouter' });
        else if (t.classList.contains('mv-pv-browse')) {
          const row = t.closest('.mv-pv-row');
          const input = row && row.querySelector('.mv-pv-baseurl');
          openAddFromProviders({ step: 2, provider: 'openai', baseUrl: input ? input.value.trim() : '' });
        }
      });
      el.providersList.addEventListener('change', (ev) => {
        const t = ev.target;
        if (!t || !t.classList) return;
        if (t.classList.contains('mv-cp-account')) syncCopilotHostField(providerRoot());
        else if (t.classList.contains('mv-im-service')) applyImagesPreset(providerRoot(), t.value);
      });
    }
  }

  return {
    setProvidersMsg, renderProvidersViewBody, paintProvidersTab, repaintProviders, providerRoot, wire,
    destroy: stopCopilotPoll,
    get providersDrawnKey() { return providersDrawnKey; }, set providersDrawnKey(v) { providersDrawnKey = v; },
  };
}
