// ui/public/models/add-model-flow.mjs — Add model in the model dialog: where the model comes from, the provider's list to tick, or the
// form for one typed by hand.
import { paintMarkedSelect } from './brand-marks.mjs';
import { jsonFetch, jsonResult } from '../http.mjs';
import { notify } from '../feedback.mjs';
import { engineLock } from '../engine-locks.mjs';
import { providerState } from './provider-state.mjs';
import { addStep2Plan, collectAddStep1, paintAddList, paintAddSelection, renderAddStep1, renderAddStep2 } from './add-model-dialog.mjs';
import { MODEL_ENGINE_NAMES } from '../../../src/shared/engine-switch.mjs';
import { paintEditorSave, renderModelEditor, setFormWhere, setModelEngine } from '../models-view.mjs';
import {
  collectImportSheet, connectionWhere, ENDPOINT_PRESETS, endpointRowMatches, renderEndpointSheet, renderGeminiSheet, renderImportSheet,
  renderOpencodeSheet,
} from '../bridge-view.mjs';
import { failedTitle } from '../action-errors.mjs';

/** A step screen's pinned regions for layoutDialog. */
const addScreenParts = (card) => ({ head: [card.querySelector(':scope > .mdl-add-head')], foot: [card.querySelector(':scope > .mdl-add-foot')] });

/** The tiles' locks, as the Catalogue builds them (catalogueData): the harnesses the credential broker turns off. */
export const addEngineLocks = () => MODEL_ENGINE_NAMES.filter((name) => engineLock(name) !== null).map((name) => ({ name, reason: 'Off while the credential broker is on' }));

/** Which control of step 1 has the focus, so a redraw hands it back: its class and its data-where / data-engine. */
function addFocusSig(n) {
  const cls = ['mdl-opt', 'mdl-hx-t', 'mdl-add-provider', 'mdl-next', 'mv-cancel', 'mdl-close'].find((c) => n?.classList?.contains(c));
  return cls ? { cls, where: n.dataset.where || '', engine: n.dataset.engine || '' } : null;
}

function setAddListMsg(card, text, kind) {
  const msg = card && card.querySelector('.mimp-msg');
  if (!msg) return;
  msg.textContent = text || '';
  msg.className = `form-msg mimp-msg${kind ? ` ${kind}` : ''}`;
}

export function createAddModelFlow({ host: el, deps }) {
  const {
    showView, beginModelDialog, showModelScreen, modelEditorEl, showModelForm, freshAddList, modelFormOptions,
    closeModelEditorDialog, openSetup, goToProviders, returnAfterAdd, setModelsMsg, refreshModelsEverywhere,
    currentModelsTab, showAllModels,
  } = deps;

  // ── Add model ──────────────────────────
  // Step 1 "Where it runs" (models/add-model-dialog.mjs), then the model: picked from the provider's own list (step 2: the
  // import, which was a dialog of its own) or entered in the model form. All of it in the model dialog, over the catalog
  // the import fills; the Providers tab's Import opens step 2 there.

  /** Step 2's screen, while it shows. */
  const addListCard = () => (deps.mvState.dlg?.screen === 'list' && el.modelEditorHost?.querySelector('.mdl-add[data-step="2"]')) || null;
  /** True while the dialog still shows `seq`'s screen `screen` — and, given `card`, that very card: an answer for another
   *  open, provider or screen is dropped, and so is one for a list left and drawn again meanwhile (Back, then Next). */
  const addLive = (seq, screen, card = null) => !!deps.mvState.dlg && deps.mvState.dlg.seq === seq && deps.mvState.dlg.screen === screen
    && (!card || addListCard() === card);
  // Step 2 screens with a list request out: Enter, a preset or List models waits for its answer (one request per card).
  const addListing = new WeakSet();

  /** Every id the catalogue lists, lower-cased: a new model may take none of them (the add is refused for colliding
   *  with ANY layer, as Duplicate's suggestion knows, duplicateModelFlow). `shadowing`: Edit a copy's plugin model, whose
   *  own plugin row does not count (the global entry the copy saves under its id shadows it). */
  function takenModelIds({ shadowing = '' } = {}) {
    const d = deps.mvState.data || {};
    const own = String(shadowing).toLowerCase();
    const plugin = (d.plugin || []).filter((m) => !own || String(m.id).toLowerCase() !== own);
    return [d.models, plugin, d.predefined].flatMap((xs) => (xs || []).map((m) => String(m.id).toLowerCase()));
  }

  /**
   * Open Add model: step 1, or step 2's list for a provider. The harness tiles draw at once with no engine list
   * (`engines: null`), then again when this open's one GET /api/engines answers (the app's readyEngines cache keeps only
   * the ready names; the tiles want each harness's reason too).
   */
  function openAddModelDialog({ step = 1, where = 'signin', provider = 'copilot', engine = 'claude', baseUrl = '', back = null } = {}) {
    if (!el.modelEditorModal || !el.modelEditorHost) return;
    deps.mvState.returnAfterAdd = back;   // addModelOn's page to go back to; every other open stays in Models
    deps.mvState.editing = null;
    deps.mvState.prefill = null;
    // An engine's own list (OpenCode) opens straight at step 2 keeping its sign-in; the provider-based lists stand on
    // the provider card, whose select names them.
    const w = step === 2 && engine !== 'opencode' && engine !== 'gemini' ? 'provider' : where;
    const dlg = beginModelDialog({ where: w, provider, engine: engine || 'claude' }, { baseUrl });
    dlg.entry = step === 2 ? 'list' : 'step1';   // the screen it opened at: Back there leaves (modelDialogBack)
    void loadAddEngines(dlg);
    if (step === 2) showAddList();
    else showAddStep1();
  }

  /** This open's /api/engines rows for the tiles; step 1 is drawn again while it shows. */
  async function loadAddEngines(dlg) {
    const { ok, data } = await jsonResult('GET', '/api/engines');
    const rows = ok && Array.isArray(data.engines) ? data.engines : null;   // null: the tiles keep saying nothing about readiness
    if (deps.mvState.dlg !== dlg || !rows) return;   // closed, or another open meanwhile
    dlg.engines = rows;
    if (dlg.screen === 'step1') showAddStep1({ redraw: true });
  }

  /** Step 1 from the flow's state. `redraw` (the engines answered): from what the step on screen holds, focus kept. */
  function showAddStep1({ redraw = false } = {}) {
    const dlg = deps.mvState.dlg;
    if (!dlg) return;
    const old = redraw ? el.modelEditorHost.querySelector('.mdl-add[data-step="1"]') : null;
    if (redraw && !old) return;
    if (old) dlg.add = { ...dlg.add, ...collectAddStep1(old) };
    const sig = old && old.contains(document.activeElement) ? addFocusSig(document.activeElement) : null;
    dlg.screen = 'step1';
    // "Change where it runs" is still the edit: its head keeps the waiting form's title ("Edit <name>").
    const title = dlg.fixedEngine ? dlg.form?.formEl?.querySelector('.mv-editor-title')?.textContent || '' : '';
    const card = renderAddStep1(dlg.add, { doc: document, providers: deps.mvState.providers, engines: dlg.engines, locks: addEngineLocks(), fixedEngine: dlg.fixedEngine || '', title });
    showModelScreen(card, { ...addScreenParts(card), focus: redraw ? '' : '.mdl-opt[aria-checked="true"]', keep: redraw });
    if (!sig) return;
    const twin = [...card.querySelectorAll(`.${sig.cls}`)].find((n) => (n.dataset.where || '') === sig.where && (n.dataset.engine || '') === sig.engine);
    try { twin?.focus({ preventScroll: true }); } catch { /* jsdom */ }
  }

  /** "Change where it runs", on an edit form: step 1 on the form's own harness (no tiles; the cards wheresFor refuses
   *  are off), preset to where it runs now. The form waits, detached, with everything typed into it. */
  function showRewhereStep() {
    const dlg = deps.mvState.dlg;
    const form = modelEditorEl();
    if (!dlg || !form || dlg.form?.formEl !== form) return;
    dlg.formDirty = dlg.formDirty || !!deps.modelEditorGuard?.changed();
    dlg.fixedEngine = form.dataset.engine || 'claude';
    dlg.add = { where: connectionWhere(form), provider: form.querySelector('.mv-conn-provider')?.value || 'copilot', engine: dlg.fixedEngine };
    showAddStep1();
  }

  /** "Change where it runs" › Continue: the same form back, now running where step 1 says; a provider's select follows
   *  step 1's choice with a bubbling change, so onModelsConnChange applies it (OpenRouter's address, Copilot's pricing). */
  function rewhereContinue(card) {
    const dlg = deps.mvState.dlg;
    const form = dlg?.form?.formEl;
    if (!form) return;
    const pick = collectAddStep1(card);
    const was = { where: connectionWhere(form), provider: form.querySelector('.mv-conn-provider')?.value || '' };
    dlg.fixedEngine = '';
    showModelForm(form, { mode: dlg.form.mode, copyFrom: dlg.form.copyFrom, from: dlg.from });
    // setFormWhere, not setConnectionWhere alone: a custom endpoint gains its routing rows (and Save waits for its address),
    // and a model leaving one loses them, so Save sends the kind picked.
    setFormWhere(form, pick.where);
    const sel = pick.where === 'provider' ? form.querySelector('.mv-conn-provider') : null;
    if (sel) {
      sel.value = pick.provider;
      sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    }
    // Where it runs is part of what Save sends: a new place is a change, so Escape asks.
    if (pick.where !== was.where || (sel && pick.provider !== was.provider)) dlg.formDirty = true;
  }

  /** Step 1's Next: a provider goes to its list; a sign-in or a custom endpoint to the form (a sign-in with its harness).
   *  On "Change where it runs" it is Continue: back to the edit form. */
  function addStep1Next(card) {
    const dlg = deps.mvState.dlg;
    if (!dlg || !card) return;
    if (dlg.fixedEngine) { rewhereContinue(card); return; }
    const pick = collectAddStep1(card);
    // Another provider than the kept list is for (the list says whose it is; dlg.add may hold a pick a redraw kept): its
    // ticks, filter and answers go.
    if (pick.provider !== dlg.list.provider) { dlg.list = freshAddList(pick.provider); dlg.seq = ++deps.modelDlgSeq; }
    dlg.add = pick;
    // An engine that lists its own models (OpenCode's sign-in) goes to that list like a provider does; a custom
    // endpoint and every other sign-in take the form.
    if (pick.where === 'provider' || (pick.where === 'signin' && (pick.engine === 'opencode' || pick.engine === 'gemini'))) showAddList();
    else showAddForm({ where: pick.where, engine: pick.engine, from: 'step1' });
  }

  /** Step 2 by hand: the model form reached through step 1 or the list, its Back going to `from`. A form this open
   *  already holds (left by Back) comes back with everything typed into it, moved to the place and provider picked now. */
  function showAddForm({ where, engine = '', provider = '', from }) {
    const dlg = deps.mvState.dlg;
    if (!dlg) return;
    deps.mvState.editing = null;
    deps.mvState.prefill = null;
    const kept = dlg.form?.mode === 'add' ? dlg.form.formEl : null;
    if (kept) {
      showModelForm(kept, { mode: 'add', from });
      // Why: A provider hides the harness field: a kept Codex form would save the model for Codex unseen.
      const harness = where === 'signin' ? engine || 'claude' : 'claude';
      if ((kept.dataset.engine || 'claude') !== harness) setModelEngine(kept, harness);
      setFormWhere(kept, where);
      const sel = where === 'provider' && provider ? kept.querySelector('.mv-conn-provider') : null;
      if (sel && sel.value !== provider) {
        sel.value = provider;
        // Why: Setting value fires no change: the old provider's address would stay and get the new provider's key.
        sel.dispatchEvent(new window.Event('change', { bubbles: true }));   // onModelsConnChange: OpenRouter's address, Copilot's pricing
      }
      paintEditorSave(kept);
      // Moving the form is not typing into it: what was typed before Back is dlg.formDirty, the guard starts clean here.
      deps.modelEditorGuard?.markClean();
      return;
    }
    const d = deps.mvState.data || { efforts: [] };
    const editor = renderModelEditor(null, d.efforts || [], { ...modelFormOptions(d), where, steps: true, provider, takenIds: takenModelIds() });
    if (where === 'signin' && engine) setModelEngine(editor, engine);
    paintEditorSave(editor);
    showModelForm(editor, { mode: 'add', from });
  }

  /** "N selected" and "Add N models" from the ticked rows, which the flow keeps (a list drawn again ticks them again), and
   *  the head box's ticked / mixed / clear state over what shows. */
  function paintAddTicks(card) {
    const dlg = deps.mvState.dlg;
    const sheet = card.querySelector('.mimp-body .mvi');
    const ids = sheet ? collectImportSheet(sheet) : [];
    if (dlg) dlg.list.ticked = new Set(ids);
    paintAddSelection(card, ids.length);
    paintAddList(card);
    const go = card.querySelector('.mimp-go');
    if (go && dlg?.busy) go.disabled = true;
  }

  /** Narrow the LISTED rows (model, id, vendor, detail; a hosted list's Free / Tools / Window too): a view, never a change
   *  to the pick. The filter's text is kept with the list. */
  function applyAddFilter(card) {
    const field = card.querySelector('.mimp-filter');
    const raw = field ? field.value : '';
    if (deps.mvState.dlg) deps.mvState.dlg.list.filter = raw;
    const sheet = card.querySelector('.mimp-body .mvi');
    if (!sheet) return;
    const q = raw.trim().toLowerCase();
    let shown = 0; let total = 0;
    for (const tr of sheet.querySelectorAll('tbody tr')) {
      const hit = endpointRowMatches(tr, sheet, q);
      tr.classList.toggle('is-filtered', !hit);
      total += 1;
      if (hit) shown += 1;
    }
    let none = sheet.querySelector('.mimp-nohits');
    if (!shown && total) {
      if (!none) {
        none = document.createElement('div');
        none.className = 'hist-empty mimp-nohits';
        sheet.appendChild(none);
      }
      none.textContent = q ? `Nothing here matches “${raw.trim()}”.` : 'Nothing here matches these filters.';
    } else if (none) none.remove();
    paintAddList(card);                                    // "N of M shown", the head box over what shows
  }

  /** A provider that cannot list (addStep2Plan `blocked`: its state word and the button that fixes it) or that has no list
   *  (`nolist`: "No list to pick from", the button enters an id instead). */
  function paintAddBlocked(card, plan) {
    const box = card.querySelector('.mdl-add-blocked');
    if (!box) return;
    const word = box.querySelector('.mdl-st');
    const fix = box.querySelector('.mdl-add-fix');
    const blocked = plan.kind === 'blocked';
    word.className = `mdl-st ${blocked ? providerState(deps.mvState.providers, plan.row, { hasModels: true }).tone : 'need'}`;
    word.textContent = plan.text;
    fix.textContent = blocked ? plan.fix : 'Enter an id instead';
    if (blocked) fix.dataset.row = plan.row;
    else fix.dataset.manual = '';
    box.hidden = false;
  }

  /** Step 2 for the flow's provider (addStep2Plan): the list kept from before, else asked for when it can be (Copilot, a
   *  provider with its address); a provider that cannot list says why. */
  function showAddList() {
    const dlg = deps.mvState.dlg;
    if (!dlg) return;
    dlg.screen = 'list';
    const provider = dlg.add.provider;
    const card = renderAddStep2({ provider, engine: dlg.add.engine, baseUrl: dlg.list.baseUrl }, { doc: document, providers: deps.mvState.providers });
    const filter = card.querySelector('.mimp-filter');
    if (filter) filter.value = dlg.list.filter;
    const key = card.querySelector('.mimp-key');
    if (key) key.value = dlg.list.apiKey;
    const plan = addStep2Plan(provider, deps.mvState.providers, { baseUrl: dlg.list.baseUrl, engine: dlg.add.engine });
    if (plan.kind !== 'list') paintAddBlocked(card, plan);
    showModelScreen(card, { ...addScreenParts(card), focus: provider === 'openai' ? '.mimp-base' : '.mimp-filter' });
    if (plan.kind !== 'list') return;
    if (dlg.list.payload) mountAddSheet(card, dlg.list.payload);
    else if (plan.source === 'copilot' || plan.auto || plan.source === 'opencode' || plan.source === 'gemini') void listAddModels();
  }

  /** Draw a listed payload into step 2: the sheet without its own title, note, buttons and message (the screen has them),
   *  the kept ticks back on, the filter applied, the foot counted. */
  function mountAddSheet(card, { endpoint, source, data }) {
    const dlg = deps.mvState.dlg;
    const sheet = endpoint ? renderEndpointSheet(data, { doc: document })
      : source === 'opencode' ? renderOpencodeSheet(data.models || [], { doc: document })
        : source === 'gemini' ? renderGeminiSheet(data.models || [], { doc: document })
          : renderImportSheet(data.models || [], { doc: document });
    sheet.querySelector(':scope > h3.mv-editor-title')?.remove();
    sheet.querySelector(':scope > small.hint:not(.mvi-warn)')?.remove();
    sheet.querySelector(':scope > .mv-editor-btns')?.remove();
    sheet.querySelector(':scope > .mvi-msg')?.remove();
    for (const cb of sheet.querySelectorAll('.mvi-cb')) if (!cb.disabled && dlg?.list.ticked.has(cb.value)) cb.checked = true;
    card.querySelector('.mimp-body')?.replaceChildren(sheet);
    applyAddFilter(card);
    paintAddTicks(card);
    const rows = sheet.querySelectorAll('.mvi-cb:not([disabled])').length;
    if (endpoint && Array.isArray(data.models) && !data.models.length) setAddListMsg(card, 'This endpoint lists no models.', 'err');
    else if (!rows && sheet.querySelector('.mvi-cb') && !sheet.querySelector('.mvi-cb:not([data-in-catalog])')) setAddListMsg(card, 'Every model here is already in the catalogue.', '');
    else setAddListMsg(card, rows ? '' : 'Nothing here can be imported.', rows ? '' : 'err');
  }

  /** Ask the provider what it has (Copilot's catalog, or an OpenAI-compatible endpoint with the key the screen holds) and
   *  draw its sheet into step 2. */
  async function listAddModels() {
    const dlg = deps.mvState.dlg;
    const card = addListCard();
    if (!dlg || !card || dlg.busy || addListing.has(card)) return;
    const typed = dlg.add.provider === 'openai';
    // The screen's address and key are kept for a redraw; the pair this request asks with travels with its answer
    // (payload) and only that pair is ever imported with, so a key typed for another address never reaches this one.
    if (typed) keepAddList(card);
    const plan = addStep2Plan(dlg.add.provider, deps.mvState.providers, { baseUrl: dlg.list.baseUrl, engine: dlg.add.engine });
    if (plan.kind !== 'list') return;
    const source = plan.source;
    const endpoint = source === 'endpoint';
    const opencode = source === 'opencode';
    const gemini = source === 'gemini';
    if (endpoint && !plan.baseUrl) {
      setAddListMsg(card, 'Give the endpoint a base URL, e.g. http://127.0.0.1:11434/v1', 'err');
      card.querySelector('.mimp-base')?.focus();
      return;
    }
    const apiKey = typed ? dlg.list.apiKey : '';
    const pair = () => ['.mimp-base', '.mimp-key'].map((s) => card.querySelector(s)?.value || '').join('\n');
    const asked = pair();
    const seq = dlg.seq;
    addListing.add(card);
    const listBtn = card.querySelector('.mimp-list');
    if (listBtn) listBtn.disabled = true;
    const go = card.querySelector('.mimp-go');
    if (go) go.disabled = true;
    setAddListMsg(card, endpoint ? 'Asking the endpoint what it serves…' : opencode ? 'Loading OpenCode models…' : gemini ? 'Loading Antigravity (AGY) models…' : 'Loading Copilot models…');
    try {
      const url = endpoint ? `/api/providers/openai/models?baseUrl=${encodeURIComponent(plan.baseUrl)}`
        : opencode ? '/api/providers/opencode/models' : gemini ? '/api/providers/gemini/models' : '/api/providers/copilot/models';
      // The endpoint's own key rides a header, never the URL (server logs, history).
      const data = await jsonFetch('GET', url, null, endpoint && apiKey ? { headers: { 'X-Worca-Endpoint-Key': apiKey } } : {});
      if (!addLive(seq, 'list', card)) return;
      dlg.list.payload = { endpoint, source, data, baseUrl: endpoint ? plan.baseUrl : '', apiKey };
      dlg.list.ticked = new Set();
      dlg.list.filter = '';
      const filter = card.querySelector('.mimp-filter');
      if (filter) filter.value = '';
      mountAddSheet(card, dlg.list.payload);
      if (pair() === asked) deps.modelEditorGuard?.markClean();   // a fresh list is the new starting point, but for an address or key typed since
    } catch (e) {
      if (addLive(seq, 'list', card)) setAddListMsg(card, e.message, 'err');
    } finally {
      addListing.delete(card);
      if (listBtn) listBtn.disabled = false;
      // A refused or failed list keeps the one already shown, with the address and key IT was listed with: its ticks arm
      // "Add N models" again.
      if (addLive(seq, 'list', card)) paintAddTicks(card);
    }
  }

  /** Keep what step 2 holds before it is left: the typed address and key, for drawing the screen again (an import sends
   *  the listed pair, dlg.list.payload, never these). The ticks and the filter are kept as they change. */
  function keepAddList(card) {
    const dlg = deps.mvState.dlg;
    if (!dlg || !card || dlg.add.provider !== 'openai') return;
    dlg.list.baseUrl = (card.querySelector('.mimp-base')?.value || '').trim();
    dlg.list.apiKey = (card.querySelector('.mimp-key')?.value || '').trim();
  }

  /** Step 2's provider changed: a new list, its ticks and filter cleared, an answer still out for the old one dropped. */
  function changeAddProvider(sel) {
    const dlg = deps.mvState.dlg;
    if (!dlg) return;
    // markedSelect painted the picked value's mark on the change: a value put back repaints it.
    if (dlg.busy) { sel.value = dlg.add.provider; paintMarkedSelect(sel.closest('.mdl-picksel')); return; }
    dlg.add = { ...dlg.add, where: 'provider', provider: sel.value };
    dlg.list = freshAddList(sel.value);
    dlg.seq = ++deps.modelDlgSeq;
    showAddList();
  }

  /** "Enter an id instead": the provider form with the list's provider; its Back returns to the list with its ticks.
   *  The OpenCode list's "Enter an id instead" keeps the engine: a sign-in's form, not a provider's. */
  function addManualForm() {
    const dlg = deps.mvState.dlg;
    const card = addListCard();
    if (!dlg || !card) return;
    keepAddList(card);
    const plan = addStep2Plan(dlg.add.provider, deps.mvState.providers, { baseUrl: dlg.list.baseUrl, engine: dlg.add.engine });
    showAddForm(plan.source === 'opencode' || plan.source === 'gemini'
      ? { where: 'signin', engine: dlg.add.engine, from: 'list' }
      : { where: 'provider', provider: dlg.add.provider, from: 'list' });
  }

  /** Back: from the form to where it was reached from (its typed work counts on the way out), from the list to step 1. */
  function modelDialogBack() {
    const dlg = deps.mvState.dlg;
    if (!dlg) return;
    // Opened by a picker on another page at this screen (the chat's OpenCode list): Back goes back to that page.
    if (deps.mvState.returnAfterAdd && dlg.entry && dlg.screen === dlg.entry) { leaveModelDialog(); return; }
    if (dlg.screen === 'form') {
      dlg.formDirty = dlg.formDirty || !!deps.modelEditorGuard?.changed();
      if (dlg.from === 'list') showAddList();
      else if (dlg.from === 'step1') showAddStep1();
    } else if (dlg.screen === 'list') {
      keepAddList(addListCard());
      showAddStep1();
    }
  }

  /** The dialog left without adding (Cancel, Close, Escape, Back on the screen it opened at): a picker's Add model on
   *  another page (the chat) goes back there, picking nothing; one opened in Models stays. */
  function leaveModelDialog() {
    const back = closeModelEditorDialog();
    if (back) location.hash = back.hash;
  }

  /** The blocked box's button: a provider that cannot list is fixed where it is fixed, with the dialog closed — Copilot
   *  signs in inside the setup assistant (as the Catalogue's own fix), a key is set on its Providers row; with no
   *  list at all it enters an id instead. */
  function addFixFlow(btn) {
    if ('manual' in btn.dataset) { addManualForm(); return; }
    const row = btn.dataset.row;
    if (!row) return;
    closeModelEditorDialog();
    if (row === 'copilot') openSetup({ entry: 'fix', step: 'models' });
    else goToProviders(row);
  }

  /** A hosted API's preset fills its base URL and the usual ${VAR} for its key (bridge-view.mjs ENDPOINT_PRESETS), then lists. */
  function applyAddPreset(btn) {
    const card = addListCard();
    const p = ENDPOINT_PRESETS[btn.dataset.preset];
    if (!card || !p || addListing.has(card)) return;   // a list is out: the fields stay what it asks
    const base = card.querySelector('.mimp-base');
    const key = card.querySelector('.mimp-key');
    if (base) base.value = p.baseUrl;
    if (key) key.value = p.keyRef;
    void listAddModels();
  }

  /** While an import is out: no Back, no Close, no second "Add N models" (Escape waits too: modelDialogBusy). */
  function paintAddBusy(card, on) {
    if (deps.mvState.dlg) deps.mvState.dlg.busy = on;
    for (const b of card.querySelectorAll('.mv-back, .mdl-close, .mimp-go')) b.disabled = on;
    if (!on) paintAddTicks(card);
  }

  /** "Add N models": today's import request. On success the dialog closes and the Catalogue shows what landed: every
   *  narrowing cleared, then "Just imported" when something was added or refreshed, Claude Code's group unfolded. */
  async function importAddModelsFlow() {
    const dlg = deps.mvState.dlg;
    const card = addListCard();
    const sheet = card && card.querySelector('.mimp-body .mvi');
    if (!dlg || !sheet) return;
    const ids = collectImportSheet(sheet);
    if (!ids.length) { setAddListMsg(card, 'Pick at least one model.', 'err'); return; }
    const src = sheet.dataset.source || 'copilot';
    const endpoint = src === 'endpoint';
    const opencode = src === 'opencode';
    const gemini = src === 'gemini';
    // The key the shown list was asked with (its payload), never what the key field holds now: a re-list that was
    // refused, or a key typed before Back, belongs to another address.
    const apiKey = endpoint ? dlg.list.payload?.apiKey || '' : '';
    paintAddBusy(card, true);
    setAddListMsg(card, 'Importing…');
    try {
      const provider = endpoint ? 'openai' : opencode ? 'opencode' : gemini ? 'gemini' : 'copilot';
      const data = await jsonFetch('POST', `/api/providers/${provider}/import-models`,
        endpoint ? { ids, baseUrl: sheet.dataset.baseurl || '', ...(apiKey ? { apiKey } : {}) } : { ids });
      // The answer belongs to the open that asked: a screen opened meanwhile (the page's Add model, by keyboard) is left as
      // it is, and a refusal that screen cannot show is a toast.
      const live = deps.mvState.dlg === dlg;
      const parts = [];
      if (data.created?.length) parts.push(`${data.created.length} added`);
      if (data.updated?.length) parts.push(`${data.updated.length} refreshed`);
      if (data.skipped?.length) parts.push(`${data.skipped.length} skipped`);
      // A local server's rows can be skipped for a reason worth reading (an embedding model, no tools).
      const why = endpoint && Array.isArray(data.skipped) ? data.skipped.filter((s) => s && s.why).map((s) => `${s.id}: ${s.why}`) : [];
      dlg.busy = false;
      const back = live ? closeModelEditorDialog() : null;
      const summary = `Imported from ${endpoint ? (data.serverLabel || 'the endpoint') : opencode ? 'OpenCode' : gemini ? 'Antigravity (AGY)' : 'Copilot'}: ${parts.join(', ') || 'nothing changed'}.${why.length ? ` ${why.join('; ')}` : ''}`;
      // Opened from a picker on another page (the chat): back there, where the picker now lists what was imported.
      if (back) {
        await refreshModelsEverywhere();
        returnAfterAdd(back, [...(data.created || []), ...(data.updated || [])]);
        notify({ tone: 'ok', title: summary });
        return;
      }
      showAllModels();
      // Land ON what was imported: the list filters to the new ids until the filter is cleared.
      const fresh = [...(data.created || []), ...(data.updated || [])];
      if (fresh.length) deps.mvState.justImported = fresh;
      // Unfold the harness the import landed on (OpenCode's own group for an OpenCode import, Claude Code's for the
      // provider-based lists) so what was added is in view.
      deps.mvState.cat.fold = { ...deps.mvState.cat.fold, [opencode ? 'opencode' : gemini ? 'gemini' : 'claude']: false };
      if (currentModelsTab() !== 'catalogue') showView('models');
      await refreshModelsEverywhere();
      setModelsMsg(summary, 'ok');
    } catch (e) {
      if (deps.mvState.dlg === dlg) setAddListMsg(card, e.message, 'err');
      else notify({ tone: 'err', title: failedTitle(e.status, 'Not imported', 'They may not have been imported'), detail: e.message });
    } finally {
      if (deps.mvState.dlg === dlg) paintAddBusy(card, false);
      else dlg.busy = false;
    }
  }

  /** A provider row's Import: what it imports lands in the CATALOG, so that shows first (showView syncs #models). */
  function openAddFromProviders(opts) {
    if (currentModelsTab() !== 'catalogue') showView('models');
    openAddModelDialog(opts);
  }

  return {
    takenModelIds, openAddModelDialog, showRewhereStep, addStep1Next, paintAddTicks, applyAddFilter, listAddModels,
    changeAddProvider, addManualForm, modelDialogBack, leaveModelDialog, addFixFlow, applyAddPreset,
    importAddModelsFlow, openAddFromProviders,
  };
}
