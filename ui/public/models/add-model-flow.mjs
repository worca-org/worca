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

const addScreenParts = (card) => ({ head: [card.querySelector(':scope > .mdl-add-head')], foot: [card.querySelector(':scope > .mdl-add-foot')] });

export const addEngineLocks = () => MODEL_ENGINE_NAMES.filter((name) => engineLock(name) !== null).map((name) => ({ name, reason: 'Off while the credential broker is on' }));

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

  const addListCard = () => (deps.mvState.dlg?.screen === 'list' && el.modelEditorHost?.querySelector('.mdl-add[data-step="2"]')) || null;
  const addLive = (seq, screen, card = null) => !!deps.mvState.dlg && deps.mvState.dlg.seq === seq && deps.mvState.dlg.screen === screen
    && (!card || addListCard() === card);
  const addListing = new WeakSet();

  function takenModelIds({ shadowing = '' } = {}) {
    const d = deps.mvState.data || {};
    const own = String(shadowing).toLowerCase();
    const plugin = (d.plugin || []).filter((m) => !own || String(m.id).toLowerCase() !== own);
    return [d.models, plugin, d.predefined].flatMap((xs) => (xs || []).map((m) => String(m.id).toLowerCase()));
  }

  function openAddModelDialog({ step = 1, where = 'signin', provider = 'copilot', engine = 'claude', baseUrl = '', back = null } = {}) {
    if (!el.modelEditorModal || !el.modelEditorHost) return;
    deps.mvState.returnAfterAdd = back;
    deps.mvState.editing = null;
    deps.mvState.prefill = null;
    const w = step === 2 && engine !== 'opencode' && engine !== 'gemini' ? 'provider' : where;
    const dlg = beginModelDialog({ where: w, provider, engine: engine || 'claude' }, { baseUrl });
    dlg.entry = step === 2 ? 'list' : 'step1';
    void loadAddEngines(dlg);
    if (step === 2) showAddList();
    else showAddStep1();
  }

  async function loadAddEngines(dlg) {
    const { ok, data } = await jsonResult('GET', '/api/engines');
    const rows = ok && Array.isArray(data.engines) ? data.engines : null;
    if (deps.mvState.dlg !== dlg || !rows) return;
    dlg.engines = rows;
    if (dlg.screen === 'step1') showAddStep1({ redraw: true });
  }

  function showAddStep1({ redraw = false } = {}) {
    const dlg = deps.mvState.dlg;
    if (!dlg) return;
    const old = redraw ? el.modelEditorHost.querySelector('.mdl-add[data-step="1"]') : null;
    if (redraw && !old) return;
    if (old) dlg.add = { ...dlg.add, ...collectAddStep1(old) };
    const sig = old && old.contains(document.activeElement) ? addFocusSig(document.activeElement) : null;
    dlg.screen = 'step1';
    const title = dlg.fixedEngine ? dlg.form?.formEl?.querySelector('.mv-editor-title')?.textContent || '' : '';
    const card = renderAddStep1(dlg.add, { doc: document, providers: deps.mvState.providers, engines: dlg.engines, locks: addEngineLocks(), fixedEngine: dlg.fixedEngine || '', title });
    showModelScreen(card, { ...addScreenParts(card), focus: redraw ? '' : '.mdl-opt[aria-checked="true"]', keep: redraw });
    if (!sig) return;
    const twin = [...card.querySelectorAll(`.${sig.cls}`)].find((n) => (n.dataset.where || '') === sig.where && (n.dataset.engine || '') === sig.engine);
    try { twin?.focus({ preventScroll: true }); } catch {}
  }

  function showRewhereStep() {
    const dlg = deps.mvState.dlg;
    const form = modelEditorEl();
    if (!dlg || !form || dlg.form?.formEl !== form) return;
    dlg.formDirty = dlg.formDirty || !!deps.modelEditorGuard?.changed();
    dlg.fixedEngine = form.dataset.engine || 'claude';
    dlg.add = { where: connectionWhere(form), provider: form.querySelector('.mv-conn-provider')?.value || 'copilot', engine: dlg.fixedEngine };
    showAddStep1();
  }

  function rewhereContinue(card) {
    const dlg = deps.mvState.dlg;
    const form = dlg?.form?.formEl;
    if (!form) return;
    const pick = collectAddStep1(card);
    const was = { where: connectionWhere(form), provider: form.querySelector('.mv-conn-provider')?.value || '' };
    dlg.fixedEngine = '';
    showModelForm(form, { mode: dlg.form.mode, copyFrom: dlg.form.copyFrom, from: dlg.from });
    setFormWhere(form, pick.where);
    const sel = pick.where === 'provider' ? form.querySelector('.mv-conn-provider') : null;
    if (sel) {
      sel.value = pick.provider;
      sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    }
    if (pick.where !== was.where || (sel && pick.provider !== was.provider)) dlg.formDirty = true;
  }

  function addStep1Next(card) {
    const dlg = deps.mvState.dlg;
    if (!dlg || !card) return;
    if (dlg.fixedEngine) { rewhereContinue(card); return; }
    const pick = collectAddStep1(card);
    if (pick.provider !== dlg.list.provider) { dlg.list = freshAddList(pick.provider); dlg.seq = ++deps.modelDlgSeq; }
    dlg.add = pick;
    if (pick.where === 'provider' || (pick.where === 'signin' && (pick.engine === 'opencode' || pick.engine === 'gemini'))) showAddList();
    else showAddForm({ where: pick.where, engine: pick.engine, from: 'step1' });
  }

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
        sel.dispatchEvent(new window.Event('change', { bubbles: true }));
      }
      paintEditorSave(kept);
      deps.modelEditorGuard?.markClean();
      return;
    }
    const d = deps.mvState.data || { efforts: [] };
    const editor = renderModelEditor(null, d.efforts || [], { ...modelFormOptions(d), where, steps: true, provider, takenIds: takenModelIds() });
    if (where === 'signin' && engine) setModelEngine(editor, engine);
    paintEditorSave(editor);
    showModelForm(editor, { mode: 'add', from });
  }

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
    paintAddList(card);
  }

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

  async function listAddModels() {
    const dlg = deps.mvState.dlg;
    const card = addListCard();
    if (!dlg || !card || dlg.busy || addListing.has(card)) return;
    const typed = dlg.add.provider === 'openai';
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
      const data = await jsonFetch('GET', url, null, endpoint && apiKey ? { headers: { 'X-Worca-Endpoint-Key': apiKey } } : {});
      if (!addLive(seq, 'list', card)) return;
      dlg.list.payload = { endpoint, source, data, baseUrl: endpoint ? plan.baseUrl : '', apiKey };
      dlg.list.ticked = new Set();
      dlg.list.filter = '';
      const filter = card.querySelector('.mimp-filter');
      if (filter) filter.value = '';
      mountAddSheet(card, dlg.list.payload);
      if (pair() === asked) deps.modelEditorGuard?.markClean();
    } catch (e) {
      if (addLive(seq, 'list', card)) setAddListMsg(card, e.message, 'err');
    } finally {
      addListing.delete(card);
      if (listBtn) listBtn.disabled = false;
      if (addLive(seq, 'list', card)) paintAddTicks(card);
    }
  }

  function keepAddList(card) {
    const dlg = deps.mvState.dlg;
    if (!dlg || !card || dlg.add.provider !== 'openai') return;
    dlg.list.baseUrl = (card.querySelector('.mimp-base')?.value || '').trim();
    dlg.list.apiKey = (card.querySelector('.mimp-key')?.value || '').trim();
  }

  function changeAddProvider(sel) {
    const dlg = deps.mvState.dlg;
    if (!dlg) return;
    if (dlg.busy) { sel.value = dlg.add.provider; paintMarkedSelect(sel.closest('.mdl-picksel')); return; }
    dlg.add = { ...dlg.add, where: 'provider', provider: sel.value };
    dlg.list = freshAddList(sel.value);
    dlg.seq = ++deps.modelDlgSeq;
    showAddList();
  }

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

  function modelDialogBack() {
    const dlg = deps.mvState.dlg;
    if (!dlg) return;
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

  function leaveModelDialog() {
    const back = closeModelEditorDialog();
    if (back) location.hash = back.hash;
  }

  function addFixFlow(btn) {
    if ('manual' in btn.dataset) { addManualForm(); return; }
    const row = btn.dataset.row;
    if (!row) return;
    closeModelEditorDialog();
    if (row === 'copilot') openSetup({ entry: 'fix', step: 'models' });
    else goToProviders(row);
  }

  function applyAddPreset(btn) {
    const card = addListCard();
    const p = ENDPOINT_PRESETS[btn.dataset.preset];
    if (!card || !p || addListing.has(card)) return;
    const base = card.querySelector('.mimp-base');
    const key = card.querySelector('.mimp-key');
    if (base) base.value = p.baseUrl;
    if (key) key.value = p.keyRef;
    void listAddModels();
  }

  function paintAddBusy(card, on) {
    if (deps.mvState.dlg) deps.mvState.dlg.busy = on;
    for (const b of card.querySelectorAll('.mv-back, .mdl-close, .mimp-go')) b.disabled = on;
    if (!on) paintAddTicks(card);
  }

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
    const apiKey = endpoint ? dlg.list.payload?.apiKey || '' : '';
    paintAddBusy(card, true);
    setAddListMsg(card, 'Importing…');
    try {
      const provider = endpoint ? 'openai' : opencode ? 'opencode' : gemini ? 'gemini' : 'copilot';
      const data = await jsonFetch('POST', `/api/providers/${provider}/import-models`,
        endpoint ? { ids, baseUrl: sheet.dataset.baseurl || '', ...(apiKey ? { apiKey } : {}) } : { ids });
      const live = deps.mvState.dlg === dlg;
      const parts = [];
      if (data.created?.length) parts.push(`${data.created.length} added`);
      if (data.updated?.length) parts.push(`${data.updated.length} refreshed`);
      if (data.skipped?.length) parts.push(`${data.skipped.length} skipped`);
      const why = endpoint && Array.isArray(data.skipped) ? data.skipped.filter((s) => s && s.why).map((s) => `${s.id}: ${s.why}`) : [];
      dlg.busy = false;
      const back = live ? closeModelEditorDialog() : null;
      const summary = `Imported from ${endpoint ? (data.serverLabel || 'the endpoint') : opencode ? 'OpenCode' : gemini ? 'Antigravity (AGY)' : 'Copilot'}: ${parts.join(', ') || 'nothing changed'}.${why.length ? ` ${why.join('; ')}` : ''}`;
      if (back) {
        await refreshModelsEverywhere();
        returnAfterAdd(back, [...(data.created || []), ...(data.updated || [])]);
        notify({ tone: 'ok', title: summary });
        return;
      }
      showAllModels();
      const fresh = [...(data.created || []), ...(data.updated || [])];
      if (fresh.length) deps.mvState.justImported = fresh;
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
