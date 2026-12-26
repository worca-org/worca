import { copyFromButton, flashCopy } from '../copy-button.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { cardAlert, clearFieldErrors, fieldError, notify, withButton } from '../feedback.mjs';
import { layoutDialog } from '../dialog-layout.mjs';
import { DISCARD_MESSAGE, guardModal } from '../modal-guard.mjs';
import { buildModelPanel } from './catalogue-model.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { connectionOf } from '../../../src/shared/connections.mjs';
import { isMaskedEcho } from '../../../src/shared/is.mjs';
import {
  applyConnectionModeIn, applyCostMode, collectExportWizard, collectModelEditor, makeEnvRow, paintEditorSave, renderExportWizard,
  renderModelEditor, setModelCost, setModelEngine, suggestDuplicateId, suggestDuplicateLabel,
} from '../models-view.mjs';
import { connectionWhere, setModelUpstream } from '../bridge-view.mjs';
import { failedTitle } from '../action-errors.mjs';

export const freshAddList = (provider, baseUrl = '') => ({ provider, baseUrl: baseUrl || '', apiKey: '', ticked: new Set(), filter: '', payload: null });

const BUILTIN_LIST_OF = Object.freeze({ claude: 'predefined', codex: 'codex', copilot: 'copilot' });

function prefillModelEditor(editor, pre) {
  if (pre.engine) setModelEngine(editor, pre.engine);
  const idInput = editor.querySelector('.mv-id');
  if (idInput) idInput.value = pre.id || '';
  if (idInput && pre.id) idInput.dataset.auto = 'off';
  const labelInput = editor.querySelector('.mv-label');
  if (labelInput) labelInput.value = pre.label && pre.label !== pre.id ? pre.label : '';
  const efforts = new Set(pre.efforts || []);
  if (efforts.size) {
    for (const cb of editor.querySelectorAll('.mv-effort-cb')) cb.checked = efforts.has(cb.value);
  }
  // Why: A global entry hides the plugin's price, so a copy saved without it is priced by the CLI.
  setModelCost(editor, pre.cost || null);
  if (pre.upstream) {
    const { apiKey, ...rest } = pre.upstream;
    setModelUpstream(editor, apiKey && !isMaskedEcho(apiKey) ? pre.upstream : rest);
  }
  const wrap = editor.querySelector('.mv-env');
  if (!wrap) return;
  const rowFor = (k) => {
    const free = [...wrap.querySelectorAll('.mv-env-row:not([data-key])')]
      .find((r) => r.querySelector('.mv-env-key').value === k && !r.querySelector('.mv-env-val').value);
    if (free) return free;
    const row = makeEnvRow();
    row.querySelector('.mv-env-key').value = k;
    wrap.appendChild(row);
    return row;
  };
  for (const [k, v] of Object.entries(pre.env || {})) rowFor(k).querySelector('.mv-env-val').value = v;
  for (const k of pre.secretKeys || []) {
    rowFor(k).querySelector('.mv-env-val').placeholder = 'value required: the plugin secret is not copied';
  }
  const msg = editor.querySelector('.mv-editor-msg');
  if (msg && (pre.secretKeys || []).length) {
    msg.textContent = `Fill in ${pre.secretKeys.join(', ')}. Secret values never leave the plugin.`;
  }
}

async function copyModelEnvValue(btn) {
  const row = btn.closest('.mv-env-row');
  const editor = btn.closest('.mv-editor');
  const id = editor && (editor.dataset.id || editor.dataset.copyFrom);
  const key = row && row.dataset.key;
  if (!id || !key) return;
  try {
    const { ok, data } = await jsonResult('GET', `/api/models/${encodeURIComponent(id)}/env-value?key=${encodeURIComponent(key)}`);
    if (!ok) return flashCopy(btn, false, 'Could not read the value');
    await copyFromButton(btn, data.value);
  } catch {
    flashCopy(btn, false);
  }
}

// Why: Show and Hide must skip a value the person typed over, or the key they typed is lost.
async function toggleModelEnvReveal(btn, fill) {
  const editor = btn.closest('.mv-editor');
  const id = editor && (editor.dataset.id || editor.dataset.copyFrom);
  if (!id) return;
  const rows = editor.querySelectorAll('.mv-env-row[data-key]');
  if (btn.dataset.on) {
    fill(() => {
      for (const row of rows) {
        const v = row.querySelector('.mv-env-val');
        if (v && v.dataset.masked !== undefined && v.value === v.dataset.original) {
          v.value = v.dataset.masked;
          v.dataset.original = v.dataset.masked;
          delete v.dataset.masked;
        }
      }
    });
    delete btn.dataset.on;
    btn.textContent = 'Show values';
    return;
  }
  try {
    const { ok, status, data } = await jsonResult('GET', `/api/models/${encodeURIComponent(id)}/env-value`);
    if (!status) throw new Error(refusalText(status, data, 'GET'));
    if (!ok || !data.env) return;
    fill(() => {
      for (const row of rows) {
        const v = row.querySelector('.mv-env-val');
        const key = row.dataset.key;
        if (!v || !(key in data.env)) continue;
        // Why: Without this, Show values replaces a key the person just typed with the stored one.
        if (v.value !== v.dataset.original) continue;
        v.dataset.masked = v.dataset.original;
        v.value = data.env[key];
        v.dataset.original = data.env[key];
      }
    });
    btn.dataset.on = '1';
    btn.textContent = 'Hide values';
  } catch (e) {
    notify({ tone: 'err', title: 'Could not show the values', detail: e.message, key: `env-reveal-${id}` });
  }
}
function onModelsCostChange(ev) {
    if (!ev.target.classList || !ev.target.classList.contains('mv-cost-mode-rb')) return;
    const editorEl = ev.target.closest('.mv-editor');
    if (editorEl) applyCostMode(editorEl);
}
function onModelsEngineChange(ev) {
  const t = ev.target;
  if (!t.classList || !t.classList.contains('mv-engine')) return;
  const editorEl = t.closest('.mv-editor');
  if (editorEl) setModelEngine(editorEl, t.value);
}
function onModelsConnChange(ev) {
    const t = ev.target;
    if (!t.classList || !t.closest('.mv-conn, .mv-conn-more')) return;
    const editorEl = t.closest('.mv-editor');
    if (!editorEl) return;
    applyConnectionModeIn(editorEl);
    const conn = editorEl.querySelector('.mv-conn');
    const provider = conn && connectionWhere(conn) === 'provider' ? conn.dataset.provider : '';
    if (provider === 'copilot' && (editorEl.querySelector('.mv-cost-mode-rb:checked')?.value || 'cli') === 'cli') {
      setModelCost(editorEl, { free: true });
    }
}

export function createModelDialog({ host: el, deps }) {
  const {
    leaveModelDialog, takenModelIds, setModelsMsg, refreshModelsEverywhere, closeModelPanel, catalogueData,
    returnAfterAdd, openModelFromAddress, showRewhereStep, addStep1Next, listAddModels, addManualForm,
    modelDialogBack, addFixFlow, applyAddPreset, importAddModelsFlow, paintAddTicks, applyAddFilter,
    changeAddProvider,
  } = deps;

  const mvEditor = { lastFocus: null };
  let modelDlgSeq = 0;
  const modelDialogBusy = () => !!deps.mvState.dlg?.busy || !!el.modelEditorModal?.querySelector('[data-fb-state="busy"]');
  const modelEditorGuard = el.modelEditorModal ? guardModal(el.modelEditorModal, {
    kind: 'form', close: () => leaveModelDialog(), discardMessage: 'This model has unsaved changes.',
  }) : null;

  function modelGuardOptions(discardMessage = 'This model has unsaved changes.') {
    return {
      discardMessage,
      busy: modelDialogBusy,
      isDirty: () => modelEditorGuard.changed() || !!deps.mvState.dlg?.formDirty,
    };
  }

  function beginModelDialog(add = {}, { baseUrl = '' } = {}) {
    const first = { where: 'signin', provider: 'copilot', engine: 'claude', ...add };
    deps.mvState.dlg = {
      screen: null, add: first, list: freshAddList(first.provider, baseUrl),
      form: null, from: null, busy: false, formDirty: false, seq: ++modelDlgSeq, engines: null,
      fixedEngine: '',
    };
    return deps.mvState.dlg;
  }

  function modelEditorEl() {
    return el.modelEditorHost ? el.modelEditorHost.querySelector('.mv-editor[data-mode]') : null;
  }

  function showModelScreen(card, { head = [], foot = [], focus = '', keep = false, discardMessage } = {}) {
    if (!el.modelEditorModal || !el.modelEditorHost) return;
    layoutDialog(card, { head, foot });
    const title = card.querySelector('.mv-editor-title');
    if (title) title.id = 'mv-editor-heading';
    el.modelEditorHost.replaceChildren(card);
    if (el.modelEditorModal.classList.contains('hidden')) {
      mvEditor.lastFocus = document.activeElement;
      el.modelEditorModal.classList.remove('hidden');
      modelEditorGuard?.opened(modelGuardOptions(discardMessage));
    } else if (!keep) modelEditorGuard?.markClean();
    if (!focus) return;
    setTimeout(() => {
      if (!card.isConnected) return;
      try { card.querySelector(focus)?.focus({ preventScroll: true }); } catch {}
    }, 0);
  }

  function modelFormOptions(d = deps.mvState.data || {}) {
    return { providers: deps.mvState.providers, copilotModels: deps.mvState.copilotModels, ...(d.codexEfforts ? { codexEfforts: d.codexEfforts } : {}), cursorEfforts: d.cursorEfforts || [], copilotEfforts: d.copilotEfforts || [], gooseEfforts: d.gooseEfforts || [], opencodeEfforts: d.opencodeEfforts || [] };
  }

  function showModelForm(editor, { mode, copyFrom = '', from = null } = {}) {
    const dlg = deps.mvState.dlg || beginModelDialog();
    dlg.screen = 'form';
    dlg.from = from;
    dlg.form = { mode, copyFrom, formEl: editor };
    showModelScreen(editor, {
      head: [editor.querySelector(':scope > .mv-editor-head')],
      foot: [editor.querySelector(':scope > .mv-editor-msg'), editor.querySelector(':scope > .mv-editor-btns')],
      focus: mode === 'edit' ? '.mv-editor-btns .btn-primary' : 'input:not([type="checkbox"]):not([disabled]), select, textarea',
    });
  }

  function openModelEditorDialog() {
    if (!el.modelEditorModal || !el.modelEditorHost) return;
    const d = deps.mvState.data || { efforts: [] };
    const pre = deps.mvState.editing ? null : deps.mvState.prefill;
    const copyOpts = pre ? { where: connectionOf({ engine: pre.engine, upstream: pre.upstream, env: pre.env }).kind, takenIds: takenModelIds({ shadowing: pre.id }) } : {};
    const editor = renderModelEditor(deps.mvState.editing, d.efforts || [], { ...modelFormOptions(d), ...copyOpts });
    if (pre) {
      prefillModelEditor(editor, pre);
      paintEditorSave(editor);
    }
    beginModelDialog();
    showModelForm(editor, { mode: deps.mvState.editing ? 'edit' : pre ? 'copy' : 'add' });
  }

  function closeModelEditorDialog() {
    if (!el.modelEditorModal || el.modelEditorModal.classList.contains('hidden')) return null;
    const back = deps.mvState.returnAfterAdd;
    deps.mvState.returnAfterAdd = null;
    el.modelEditorModal.classList.add('hidden');
    el.modelEditorHost?.replaceChildren();
    deps.mvState.editing = null; deps.mvState.prefill = null;
    deps.mvState.dlg = null;
    modelDlgSeq += 1;
    try { mvEditor.lastFocus?.focus(); } catch {}
    return back;
  }
  async function saveHideBuiltinModels(cb) {
    const wanted = cb.checked;
    const engine = cb.dataset.engine || 'claude';
    const name = engineLabel(engine);
    const hadFocus = document.activeElement === cb;
    cb.disabled = true;
    try {
      await jsonFetch('POST', '/api/settings', engine === 'claude' ? { hideBuiltinModels: wanted } : { hideBuiltinEngines: { [engine]: wanted } });
      setModelsMsg(wanted ? `${name}'s built-in models hidden from every picker. Runs that already use one keep working.` : `${name}'s built-in models shown again.`, 'ok');
      if (wanted && openBuiltinOf(engine)) closeModelPanel();
      await refreshModelsEverywhere();
    } catch (e) {
      cb.checked = !wanted;
      setModelsMsg(e.message, 'err');
    } finally {
      cb.disabled = false;
      if (hadFocus && (!document.activeElement || document.activeElement === document.body)) {
        const next = [...(el.modelsList?.querySelectorAll('.mv-hide-builtin[data-engine]') || [])].find((n) => n.dataset.engine === engine);
        try { next?.focus({ preventScroll: true }); } catch {}
      }
    }
  }

  function openBuiltinOf(engine) {
    const open = deps.mvState.cat.open;
    if (!open || buildModelPanel(catalogueData(), open)?.source !== 'builtin') return false;
    const lc = open.toLowerCase();
    return (deps.mvState.data?.[BUILTIN_LIST_OF[engine]] || []).some((m) => m && String(m.id).toLowerCase() === lc);
  }

  function duplicateModelFlow(id) {
    const d = deps.mvState.data || {};
    const src = (d.models || []).find((m) => m.id === id);
    if (!src || !el.modelEditorModal || !el.modelEditorHost) return;
    const taken = [d.models, d.plugin, d.predefined].flatMap((xs) => (xs || []).map((m) => m.id));
    deps.mvState.editing = null;
    deps.mvState.prefill = null;
    const editor = renderModelEditor(src, d.efforts || [], {
      ...modelFormOptions(d),
      copyFrom: src.id,
      id: suggestDuplicateId(src.id, taken),
      label: suggestDuplicateLabel(src),
      where: connectionOf(src).kind,
      takenIds: takenModelIds(),
    });
    beginModelDialog();
    showModelForm(editor, { mode: 'copy', copyFrom: src.id });
  }

  async function editPluginCopyFlow(plugin, id) {
    const dlg = deps.mvState.dlg;
    try {
      const data = await jsonFetch('GET', `/api/plugins/${encodeURIComponent(plugin)}/model-env?id=${encodeURIComponent(id)}`);
      if (deps.mvState.dlg !== dlg) return;
      deps.mvState.editing = null;
      deps.mvState.prefill = data;
      openModelEditorDialog();
    } catch (e) {
      setModelsMsg(e.message, 'err');
    }
  }

  function openShareDialog() {
    if (!el.modelEditorModal || !el.modelEditorHost) return;
    deps.mvState.editing = null;
    deps.mvState.prefill = null;
    const models = Array.isArray(deps.mvState.data?.models) ? deps.mvState.data.models : [];
    const card = renderExportWizard(models, { doc: document });
    beginModelDialog().screen = 'share';
    showModelScreen(card, {
      head: [card.querySelector(':scope > .mvx-head')],
      foot: [card.querySelector(':scope > .mvx-msg'), card.querySelector(':scope > .mv-editor-btns')],
      focus: '.mvx-model-cb, .mvx-name',
      discardMessage: DISCARD_MESSAGE,
    });
  }

  async function exportPluginFlow() {
    const dlg = deps.mvState.dlg;
    const wiz = dlg?.screen === 'share' ? el.modelEditorHost?.querySelector('.mvx') : null;
    if (!wiz) return;
    const msg = wiz.querySelector('.mvx-msg');
    const say = (text) => { if (msg) { msg.textContent = text; msg.className = 'form-msg mvx-msg err'; } };
    const body = collectExportWizard(wiz);
    if (!body.models.length) return say('pick at least one model');
    if (!body.name) return say('plugin name is required');
    if (!body.dest) return say('destination folder is required');
    if (msg) { msg.textContent = ''; msg.className = 'form-msg mvx-msg'; }
    const r = await withButton(wiz.querySelector('.mvx-export'), async () => {
      const { ok, status, data } = await jsonResult('POST', '/api/models/export-plugin', body);
      return ok ? { ok: true, data } : { ok: false, status, error: refusalText(status, data) };
    }, { busy: 'Exporting…', done: 'Exported' });
    if (r.skipped) return;
    const live = deps.mvState.dlg === dlg;
    if (!r.ok) return live ? say(r.error) : notify({ tone: 'err', title: failedTitle(r.status, 'Not exported', 'It may not have been exported'), detail: r.error });
    if (live) closeModelEditorDialog();
    const omitted = Array.isArray(r.data?.omitted) ? r.data.omitted : [];
    notify({
      tone: 'ok',
      title: `Plugin scaffold written to ${r.data?.dir}.`,
      detail: omitted.length ? `Not included: ${omitted.map((o) => `${o.what} (${o.id})`).join(', ')}.` : '',
    });
  }

  async function saveModelEditorFlow() {
    const rootEl = modelEditorEl();
    if (!rootEl) return;
    const dlg = deps.mvState.dlg;
    rootEl.querySelector('.mv-editor-btns')?.setAttribute('data-card-actions', '');
    clearFieldErrors(rootEl);
    cardAlert(rootEl, null);
    const { id, body } = collectModelEditor(rootEl);
    if (!id && !body.id) { fieldError(rootEl.querySelector('.mv-id'), 'model id is required'); return; }
    const editing = !!id;
    const r = await withButton(rootEl.querySelector('.mv-save'), async () => {
      const { ok, status, data } = await jsonResult(editing ? 'PATCH' : 'POST', editing ? `/api/models/${encodeURIComponent(id)}` : '/api/models', body);
      return ok ? { ok: true } : { ok: false, status, error: refusalText(status, data) };
    }, editing ? {} : { done: 'Added' });
    if (r.skipped) return;
    const live = deps.mvState.dlg === dlg;
    if (!r.ok) {
      const detail = /^unknown model to copy from /.test(r.error) ? 'The model this copies was removed. Type the values it masked, then Add.' : r.error;
      const title = editing ? failedTitle(r.status) : failedTitle(r.status, 'Not added', 'It may not have been added');
      if (!live) { notify({ tone: 'err', title, detail }); return; }
      cardAlert(rootEl, { title, detail });
      paintEditorSave(rootEl);
      return;
    }
    const back = live ? closeModelEditorDialog() : null;
    await refreshModelsEverywhere();
    if (back && !editing) {
      returnAfterAdd(back, [body.id]);
      notify({ tone: 'ok', title: `Model added: ${body.id}.` });
      return;
    }
    if (!editing) openModelFromAddress(body.id);
    setModelsMsg(editing ? 'Model saved.' : 'Model added.', 'ok');
  }

  function onModelDialogClick(ev) {
    const t = ev.target.closest('button');
    if (!t || !el.modelEditorModal.contains(t)) return;
    const c = t.classList;
    if (c.contains('mv-cancel') || c.contains('mvx-cancel') || c.contains('mdl-close')) { modelEditorGuard?.cancel(); return; }
    // Why: While a Save is out no button may change the screen: its refusal would land on a form nobody sees.
    if (modelDialogBusy()) return;
    if (c.contains('mdl-next')) addStep1Next(t.closest('.mdl-add'));
    else if (c.contains('mv-back')) modelDialogBack();
    else if (c.contains('mv-rewhere')) showRewhereStep();
    else if (c.contains('mdl-manual')) addManualForm();
    else if (c.contains('mdl-add-fix')) addFixFlow(t);
    else if (c.contains('mimp-go')) void importAddModelsFlow();
    else if (c.contains('mimp-list')) void listAddModels();
    else if (c.contains('mimp-preset')) applyAddPreset(t);
    else if (c.contains('mv-env-add')) {
      const wrap = modelEditorEl()?.querySelector('.mv-env');
      if (wrap) { wrap.appendChild(makeEnvRow()); paintEditorSave(modelEditorEl()); }
    } else if (c.contains('mv-env-rm')) {
      const row = t.closest('.mv-env-row');
      const editorEl = t.closest('.mv-editor');
      if (row) { row.remove(); paintEditorSave(editorEl); }
    } else if (c.contains('mv-env-copy')) copyModelEnvValue(t);
    else if (c.contains('mv-env-reveal')) toggleModelEnvReveal(t, modelEditorGuard.fill);
    else if (c.contains('mv-save')) saveModelEditorFlow();
    else if (c.contains('mvx-export')) void exportPluginFlow();
  }

  function onModelDialogChange(ev) {
    const t = ev.target;
    const card = t && t.closest ? t.closest('.mdl-add[data-step="2"]') : null;
    if (!card) return;
    if (t.classList.contains('mdl-add-provider')) changeAddProvider(t);
    else if (t.classList.contains('mvi-all')) {
      const sheet = t.closest('.mvi');
      if (sheet) for (const c of sheet.querySelectorAll('tbody tr:not(.is-filtered) .mvi-cb')) { if (!c.disabled) c.checked = t.checked; }
      paintAddTicks(card);
    } else if (t.classList.contains('mvi-cb')) paintAddTicks(card);
    else if (t.closest('.mvi-or-filters')) { applyAddFilter(card); paintAddTicks(card); }
  }

  function wire() {
    if (el.modelEditorModal) {
      el.modelEditorModal.addEventListener('click', onModelDialogClick);
      for (const fn of [onModelDialogChange, onModelsCostChange, onModelsConnChange, onModelsEngineChange]) el.modelEditorModal.addEventListener('change', fn);
      el.modelEditorModal.addEventListener('input', (ev) => {
        const card = ev.target?.classList?.contains('mimp-filter') ? ev.target.closest('.mdl-add[data-step="2"]') : null;
        if (card) applyAddFilter(card);
      });
      el.modelEditorModal.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' || !ev.target?.classList) return;
        if (!ev.target.classList.contains('mimp-base') && !ev.target.classList.contains('mimp-key')) return;
        ev.preventDefault();
        void listAddModels();
      });
    }
  }

  return {
    modelEditorGuard, beginModelDialog, modelEditorEl, showModelScreen, modelFormOptions, showModelForm,
    openModelEditorDialog, closeModelEditorDialog, saveHideBuiltinModels, duplicateModelFlow, editPluginCopyFlow,
    openShareDialog, wire,
    get modelDlgSeq() { return modelDlgSeq; }, set modelDlgSeq(v) { modelDlgSeq = v; },
  };
}
