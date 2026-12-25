// ui/public/models/providers-controller.mjs — the Models page's Providers tab: one row per provider, its keys and its test, and the
// Copilot sign-in, which asks GitHub until the person has typed the code.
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

// Typing survives a redraw (a fold, another row's Save, Refresh usage, a sign-in, a catalogue change). Every drawn field
// is stamped with what it was drawn with (data-drawn); before the next draw each field whose value differs is read,
// keyed by its row, its classes and data-provider/-kind/-field, and put back into its twin once drawn. A Save stamps its
// own row with what it sent (patchProviderFlow), so the row just saved shows the server's values, and a field changed after
// the click keeps the change, put back to its old value too. The cursor goes to the twin too.
const PV_FIELDS = 'input, select';
const pvValue = (c) => (c.type === 'checkbox' ? String(c.checked) : c.value);
const pvFieldKey = (c) => [c.className, c.dataset.provider || '', c.dataset.kind || '', c.dataset.field || ''].join('|');
const pvFocusKey = (c) => `${c.closest('.mv-pv-card[data-row]')?.dataset.row || ''}|${pvFieldKey(c)}`;
/** The image model is one field drawn two ways (the service's list, or a typed id): carried by its field alone. */
const isImagesModel = (c) => c.matches('.mv-im-model-pick, .mv-im-model');

function stampProviderFields(scope) {
  for (const c of scope.querySelectorAll(PV_FIELDS)) c.dataset.drawn = pvValue(c);
}

/** The row's fields count as drawn with what a Save sent. A masked key put back (another image service does it) is no edit:
 *  the key it stands for may have given way to the one just saved. */
function stampSentFields(row, sent) {
  for (const c of row.querySelectorAll(PV_FIELDS)) {
    const drawn = isMaskedEcho(c.value) ? c.value : sent.get(pvFieldKey(c));
    if (drawn !== undefined) c.dataset.drawn = drawn;
  }
}

/** The edited fields on screen, row by row; the image service and the speech engines marked as leads. An edited image
 *  service takes its row along: put back alone it would fill the row with its own defaults. Not an untouched key, which
 *  never follows the address to another origin (applyImagesPreset, and the server on a Save). */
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

/** The image model put back the way a pick goes: an id on the service's list is selected, anything else is typed. */
function restoreImagesModel(item, value) {
  if (!item.querySelector('.mv-im-model-pick')) item.querySelector('.mv-im-model-list')?.click();   // the list, when the service has one
  const pick = item.querySelector('.mv-im-model-pick');
  if (pick && value !== '__other__' && [...pick.options].some((o) => o.value === value)) { pick.value = value; return; }
  if (pick) { pick.value = '__other__'; pick.dispatchEvent(new window.Event('change', { bubbles: true })); }   // "Other model…"
  const typed = item.querySelector('.mv-im-model');
  if (typed) typed.value = value === '__other__' ? '' : value;
}

/** Put the edits back into the tab just drawn. The image service and the speech engines go first, each announced
 *  (applyImagesPreset and the engine's own listener set the fields they decide); the rest follow. */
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
  // "Other model…" and "Pick from list" focus the field they draw: a redraw moves no cursor.
  const now = document.activeElement;
  if (now !== focused && root.contains(now)) {
    if (focused && focused !== document.body && focused.isConnected) focused.focus();
    else now.blur();
  }
}

const COPILOT_ACCOUNT_LABELS = { individual: 'Individual', business: 'Business', enterprise: 'Enterprise', 'ghe-com': 'GHE.com tenant' };

/** Where the Copilot sign-in lives, for messages: githubHost is null for a GHE.com tenant setting without a usable host. */
function copilotHostLabel(c) {
  return (c && c.githubHost) || (c && c.accountType === 'ghe-com' ? 'your GHE.com tenant' : 'github.com');
}

/** One line of "what to do about it" for the failures that have an obvious answer. `name` is the row's: the
 *  OpenRouter row has no base URL to point at a local server. */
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

  // The content the Providers tab was last drawn from (paintProvidersTab compares it): '' = draw on the next show.
  let providersDrawnKey = '';

  function setProvidersMsg(text, kind) {
    reportStatus(el.providersMsg, 'form-msg', text, kind);
  }

  /** The catalogue's models (your own, plugin and team policy) counted per provider row: the rows' summaries and states. */
  function providerCounts() {
    const d = deps.mvState.data;
    return providerModelCounts([...(d?.models || []), ...(d?.plugin || []), ...(d?.policy || [])], deps.mvState.providers);
  }

  /** What a draw of the Providers tab shows. Draw and paint compare this one key, so a catalogue change redraws. */
  function providersKey(counts) {
    return JSON.stringify([deps.mvState.providers, deps.mvState.signIn, counts]);
  }

  /** True from a Sign in click until its device flow has started (or failed to). The save's redraw gives the row a fresh
   *  Sign in button while the page re-reads the catalogue: it is drawn disabled then, so no second device flow starts. */
  let copilotSignInStarting = false;

  /** The Copilot row's Sign in button follows copilotSignInStarting (a redraw draws it enabled). */
  function syncCopilotSignInButton() {
    const b = providerRoot()?.querySelector('.mv-cp-signin');
    if (!b) return;
    b.disabled = copilotSignInStarting;
    if (copilotSignInStarting) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
  }

  /** The Providers tab, drawn from mvState (loadModelsView reads it), with the open rows and the catalogue's model
   *  counts; what was typed is carried over. Records what it drew (paintProvidersTab).
   *  No payload (before the first read, or after a failed one, whose line says why): no card, and a card an earlier
   *  read drew is taken away, so no flow acts on a payload that is gone (a Save would send a form of defaults). */
  function renderProvidersViewBody() {
    if (!el.providersList) return;
    const refocus = focusTwin(el.providersList, pvFocusKey);
    if (!deps.mvState.providers) { providersDrawnKey = ''; el.providersList.replaceChildren(); return; }
    const counts = providerCounts();
    const edits = providerEdits(el.providersList);
    el.providersList.replaceChildren(renderProvidersTab(deps.mvState.providers, { signIn: deps.mvState.signIn, open: deps.mvState.pvOpen, counts }));
    stampProviderFields(el.providersList);
    restoreProviderEdits(el.providersList, edits);
    syncCopilotHostField(el.providersList);   // a restored Account choice shows or hides the GHE.com host
    syncCopilotSignInButton();
    refocus();
    providersDrawnKey = providersKey(counts);
    // OpenRouter's free-model allowance, read afresh each time the card is drawn.
    refreshFreeDaily({ force: true });
  }

  /** The Providers tab, drawn only while that tab shows and only when its content changed since the last draw:
   *  a tab switch keeps a typed key, and a window focus that re-reads the same payload (a broker's) redraws nothing. */
  function paintProvidersTab() {
    if (currentModelsTab() !== 'providers') return;
    if (providersKey(providerCounts()) === providersDrawnKey) return;
    renderProvidersViewBody();
  }

  /** A page-level message, on the line of the Models tab that is showing (Providers, else the Catalogue's). */
  function setTabMsg(text, kind) {
    if (currentModelsTab() === 'providers') setProvidersMsg(text, kind);
    else setModelsMsg(text, kind);
  }

  /** The provider rows live on the Providers tab, but their flows still repaint by name. */
  function repaintProviders() {
    if (currentModelsTab() === 'providers') renderProvidersViewBody();
    else if (currentView() === 'models') renderModelsViewBody();
  }

  // ── Providers ──────────────────────
  /** Where the provider rows render: the Providers tab's list. */
  function providerRoot() { return el.providersList; }

  /** A provider card's failure, the house way: a card alert above the card's buttons. null clears it.
   *  A failure unfolds its row, so it can be seen; a clear unfolds nothing. */
  function providerAlert(name, title, detail) {
    const row = providerRoot()?.querySelector(`.mv-pv-row[data-provider="${name}"]`);
    if (!row) return;
    if (title) { deps.mvState.pvOpen[name] = true; toggleProviderRow(providerRoot(), name, true); }
    cardAlert(row.closest('.mv-pv-card') || row, title ? { title, detail } : null);
  }

  /** Row `name`'s fold item on the Providers tab (section.mv-pv-card[data-row]), or null. */
  function providerItem(name) {
    return [...(providerRoot()?.querySelectorAll('.mv-pv-card[data-row]') || [])].find((r) => r.dataset.row === name) || null;
  }

  /** The card's grey guidance line; an error goes to providerAlert under `title` instead. '' clears both. */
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
    if (ok) deps.mvState.providers = data;   // else keep what we have
    return ok;
  }

  let copilotPollTimer = null;
  function stopCopilotPoll() { if (copilotPollTimer) { clearTimeout(copilotPollTimer); copilotPollTimer = null; } }

  /** The Copilot row has a field changed since it was drawn: an Account, GHE.com host or cap not saved yet. Raw drawn
   *  values only (providerEdits), so no host is parsed here: ghe-host.mjs stays the one parser. */
  function copilotRowEdited() {
    const root = providerRoot();
    return !!root && providerEdits(root).some((e) => e.row === 'copilot');
  }

  /** Sign in. The server signs in on the SAVED host, and the token commit re-checks it, so an unsaved row is saved first
   *  (the row's own Save: same body, same checks); a refused save starts no sign-in. `btn`: the clicked Sign in button. */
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
        if (!answered) { copilotPollTimer = setTimeout(poll, 8000); return; }   // no answer: ask again, a little later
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

  /** What a Save of the row sends, field by field (stampSentFields). */
  const rowValues = (name) => new Map([...(providerItem(name)?.querySelectorAll(PV_FIELDS) || [])].map((c) => [pvFieldKey(c), pvValue(c)]));

  // The row's Save button shows busy → "Saved"; the row's line carries only errors.
  // `onError(message, code)`, when given, shows a refused Save in the row's own place instead of the card's alert. `sent`:
  // rowValues of the moment `body` was collected, when that is not now.
  async function patchProviderFlow(name, body, { btn = null, onError = null, sent = rowValues(name) } = {}) {
    setProviderMsg(name, '');
    const wasConnected = name === 'copilot' && !!(deps.mvState.providers && deps.mvState.providers.copilot && deps.mvState.providers.copilot.connected);
    const r = await withButton(btn, async () => {
      const { ok, status, data } = await jsonResult('PATCH', `/api/providers/${encodeURIComponent(name)}`, body);
      if (!ok) return { ok: false, error: refusalText(status, data), code: data.code, status };
      deps.mvState.providers = data;
      // The row just saved shows what the server keeps (a typed key gives way to its masked echo): what was sent counts as
      // drawn, so neither redraw below carries it over. Other rows keep what was typed in them, and so does this one what
      // was changed while the Save was out.
      const saved = providerItem(name);
      if (saved) stampSentFields(saved, sent);
      repaintProviders();
      // Readiness may have changed: the catalog's needs-sign-in state and every picker follow.
      await refreshModelsEverywhere();
      return { ok: true };
    }, { done: 'Saved' });
    if (r.skipped) return false;
    if (!r.ok) {
      if (onError) onError(r.error, r.code, r.status);
      else setProviderMsg(name, r.error, true, failedTitle(r.status));
      return false;
    }
    // A change of the GitHub host signs the Copilot account out (a token belongs to one host): say so.
    if (wasConnected && !(deps.mvState.providers.copilot && deps.mvState.providers.copilot.connected)) {
      setProviderMsg('copilot', `Signed out: sign in again on ${copilotHostLabel(deps.mvState.providers.copilot)}.`);
    }
    // The repaint replaced the clicked button: give its successor the "Saved" state.
    if (btn && !btn.isConnected) {
      const cls = ['mv-sp-save', 'mv-im-save', 'mv-so-save'].find((c) => btn.classList.contains(c)) || 'mv-pv-save';
      const next = providerRoot()?.querySelector(`.mv-pv-row[data-provider="${name}"] .${cls}`);
      if (next) await withButton(next, () => undefined, { done: 'Saved' });
    }
    return true;
  }

  /** Ask before a Copilot change that moves the GitHub host while signed in (the sign-in belongs to the old host). */
  function confirmCopilotHostSwitch(c, toLabel) {
    return confirmModal({
      title: `Switch to ${toLabel}?`,
      message: `Switch to ${toLabel}? This signs you out of GitHub Copilot${c.login ? ` (@${c.login})` : ''}, because the sign-in belongs to ${copilotHostLabel(c)}.`,
      confirmLabel: 'Switch and sign out', danger: true,
    });
  }

  /** The Copilot row's Save: the account, the GHE.com host (with a GHE.com account) and the cap go together. A change that
   *  moves the GitHub host while signed in asks first: the server signs the account out (a sign-in belongs to one host).
   *  The save names the account the question named (agreedSignOut): the server refuses to sign out any other, and then
   *  the row is read again, once. Sign in runs it too, for a row not saved yet. Resolves true once the server kept it,
   *  false when nothing was saved. */
  async function copilotSaveFlow(btn, again = false) {
    const body = collectProviderRow(providerRoot(), 'copilot');
    if (!body) return false;
    const sent = rowValues('copilot');   // the question and the read below take their time
    const c = (deps.mvState.providers && deps.mvState.providers.copilot) || {};
    // The server's normalization (normalizeGheHost), so an unchanged host typed with https:// or a trailing / asks nothing.
    const toHost = body.accountType === 'ghe-com'
      ? String(body.enterpriseHost || '').toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '')
      : 'github.com';
    // Where a sign-in lives: githubHost, else github.com for the non-GHE.com types. Null (a GHE.com setting
    // without a usable host) never equals the new host: the save moves the sign-in.
    const hostOf = (p) => p.githubHost || (p.accountType === 'ghe-com' ? null : 'github.com');
    const label = body.accountType === 'ghe-com' ? (toHost || 'the new host') : (COPILOT_ACCOUNT_LABELS[body.accountType] || body.accountType);
    const unchecked = () => { setProviderMsg('copilot', "Couldn't check the GitHub Copilot sign-in.", true, 'Not saved'); return false; };
    let agreedSignOut = null;
    // The yes covers only the account and host the question named: read again, and ask about any other.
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

  /** "Remove speech models": frees the built-in engines' downloads; the next mic use fetches them again. */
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

  /** The Speech row's per-service Test (docs/speech.md): tests what is on screen, like testProviderFlow.
   *  Testing… → Works on the button, with what answered in a toast; a failure is the card's alert. */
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

  /** The Image generation row's Test picture: makes one picture from what is on screen, like testSpeechFlow.
   *  Testing… → Works on the button; the picture and its time, or the reason it failed, in the row itself. */
  async function testImagesFlow(btn) {
    const typed = collectImagesRow(providerRoot()) || {};
    setProviderMsg('images', '');
    await testFlow(btn, '/api/images/test', typed, {
      ok: (data) => showImagesTest(providerRoot(), data),
      fail: (why) => showImagesTest(providerRoot(), { ok: false, message: why }),
    });
  }

  /** The Sound row's Test: lists the voices the key reaches. An unchanged key is not sent, so the saved one is tested.
   *  Testing… → Works on the button; "Key works · n voices", or the reason it failed, in the row itself. */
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
    // What the user is LOOKING at, not what is stored: an unsaved base URL or key is tested as typed,
    // and a local endpoint therefore answers for itself instead of for api.openai.com.
    const typed = (name === 'copilot' ? null : collectProviderRow(providerRoot(), name)) || {};
    // The OpenRouter row is not an upstream provider, so the shared labels do not name it.
    const label = name === 'openrouter' ? 'OpenRouter' : PROVIDER_LABELS[name] || name;
    setProviderMsg(name, '');
    const where = () => typed.baseUrl || (deps.mvState.providers && deps.mvState.providers[name] && deps.mvState.providers[name].baseUrl) || '';
    // The button shows Testing… → Connected, the toast says what answered; a failure is the card's alert.
    await testFlow(btn, `/api/providers/${encodeURIComponent(name)}/test`,
      { ...(typed.baseUrl ? { baseUrl: typed.baseUrl } : {}), ...(typed.apiKey !== undefined ? { apiKey: typed.apiKey } : {}) }, {
        done: 'Connected',
        ok: (data) => {
          const models = data.models != null ? ` with ${data.models} model${data.models === 1 ? '' : 's'}` : '';
          // `detail` is what the endpoint says about the key itself — OpenRouter's credit, free-model
          // allowance and rate limit (provider-ops formatOpenRouterKeyInfo); never the key.
          const detail = `${where() || label} answered${models}.${data.detail ? ` Key: ${data.detail}.` : ''}${hasUnsavedProviderEdits(name, typed) ? ' Press Save to keep these settings.' : ''}`;
          notify({ tone: 'ok', key: `provider-test-${name}`, title: `${label} connected`, detail });
        },
        // Worca itself not answering says nothing about the endpoint or the key: no address, no hint.
        fail: (why, { status }) => setProviderMsg(name, status ? `${where() ? `${where()}: ` : ''}${why}${providerFixHint(why, name)}` : why,
          true, `${label}: connection failed`),
      });
  }

  /** Whether the row carries edits the user has not saved — the test used them, the runs will not. */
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

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    // The Providers tab's own delegation: the same buttons, on the tab that now owns them.
    if (el.providersList) {
      el.providersList.addEventListener('click', (ev) => {
        const t = ev.target.closest('button');
        if (!t) return;
        // A row's head folds or unfolds it; the open rows are kept through every redraw.
        if (t.classList.contains('mdl-fold')) {
          const row = t.closest('.mv-pv-card[data-row]')?.dataset.row;
          if (row) deps.mvState.pvOpen[row] = toggleProviderRow(providerRoot(), row);
        } else if (t.classList.contains('mv-cp-signin')) copilotSignInFlow(t);
        else if (t.classList.contains('mv-cp-cancel')) { stopCopilotPoll(); deps.mvState.signIn = null; renderProvidersViewBody(); }
        else if (t.classList.contains('mv-cp-signout')) copilotSignOutFlow();
        // Like OpenRouter's and the OpenAI-compatible row's: the import lands in the CATALOG, so it opens there (step 2).
        else if (t.classList.contains('mv-cp-fetch-models')) openAddFromProviders({ step: 2, provider: 'copilot' });
        else if (t.classList.contains('mv-cp-quota-refresh')) refreshCopilotQuotaFlow(t);
        // The OpenRouter row's Save before the generic one, which would send only its key and cap.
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
          // A row that cannot be saved is refused here, in the row's words, and sends nothing.
          const problem = imagesRowProblem(providerRoot());
          if (problem) showImagesSaveError(providerRoot(), problem);
          else patchProviderFlow('images', collectImagesRow(providerRoot()), { btn: t, onError: (msg) => showImagesSaveError(providerRoot(), msg) });
        }
        else if (t.classList.contains('mv-im-test')) testImagesFlow(t);
        else if (t.classList.contains('mv-so-save')) patchProviderFlow('sound', collectSoundRow(providerRoot()), { btn: t });
        else if (t.classList.contains('mv-so-test')) testSoundFlow(t);
        else if (t.classList.contains('mv-sp-clear')) clearSpeechCacheFlow(t);
        // OpenRouter's catalog, listed with the key its calls carry; the import lands in the CATALOG, like the row below.
        else if (t.classList.contains('mv-or-browse')) openAddFromProviders({ step: 2, provider: 'openrouter' });
        else if (t.classList.contains('mv-pv-browse')) {
          // The import lands in the CATALOG, so it opens there — with this row's endpoint filled in.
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
