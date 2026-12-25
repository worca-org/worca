// ui/public/models/model-dialog.mjs — the model dialog (#model-editor-modal): the form of one model, Duplicate, and Share as
// plugin. Add model draws its steps in the same dialog.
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

/** Step 2's list state for `provider`: the address and key typed, the ticked ids, the filter and the last listed payload. */
export const freshAddList = (provider, baseUrl = '') => ({ provider, baseUrl: baseUrl || '', apiKey: '', ticked: new Set(), filter: '', payload: null });

// "Hide built-in models" per harness, saved on change: Claude Code's is the `hideBuiltinModels`
// key (setup, the CLI, Ask and team policy read it), Codex's and Copilot's are `hideBuiltinEngines`. Every picker reads
// the flags off /api/config, so the refresh below repaints them all. Hiding closes a side panel on a built-in of that
// harness: its row leaves the list.
const BUILTIN_LIST_OF = Object.freeze({ claude: 'predefined', codex: 'codex', copilot: 'copilot' });

// "Edit a copy" prefill: create-mode editor seeded from a plugin
// model — id/label/efforts/pricing plus its literal/${VAR} env values; each
// {secret} key becomes an EMPTY row the user must fill (the plugin's secret is
// never copied). Saving POSTs a global entry that shadows the plugin one —
// INCLUDING its pricing, since a global entry shadows the plugin's price too
// (config.mjs modelCostConfig), so a copy that dropped it would silently go
// back to being priced by the CLI.
function prefillModelEditor(editor, pre) {
  if (pre.engine) setModelEngine(editor, pre.engine);
  const idInput = editor.querySelector('.mv-id');
  if (idInput) idInput.value = pre.id || '';
  // The plugin model's id is the copy's on purpose (it shadows the plugin's): the upstream set below must not swap
  // it for a <provider>-<upstream id> handle (applyConnectionModeIn suggests one only while data-auto is not "off").
  if (idInput && pre.id) idInput.dataset.auto = 'off';
  const labelInput = editor.querySelector('.mv-label');
  if (labelInput) labelInput.value = pre.label && pre.label !== pre.id ? pre.label : '';
  const efforts = new Set(pre.efforts || []);
  if (efforts.size) {
    for (const cb of editor.querySelectorAll('.mv-effort-cb')) cb.checked = efforts.has(cb.value);
  }
  setModelCost(editor, pre.cost || null);
  // A bridged source (Edit a copy of a plugin model): the upstream
  // travels, but a MASKED key echo must not — create mode stores literally.
  if (pre.upstream) {
    const { apiKey, ...rest } = pre.upstream;
    setModelUpstream(editor, apiKey && !isMaskedEcho(apiKey) ? pre.upstream : rest);
  }
  const wrap = editor.querySelector('.mv-env');
  if (!wrap) return;
  // A form for its own endpoint starts with the two rows it needs (ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN): the
  // plugin's value, or its secret's empty row, takes the empty new row of that name, so no two rows share one.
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

// Copy a stored env value to the clipboard — the REAL value, not the mask.
// The user already owns it on disk (~/.worca-cc/settings.json); the reveal is
// a deliberate single-value GET, keyed by the row's STORED key (dataset.key,
// frozen at render), so it works even after the key input was edited.
async function copyModelEnvValue(btn) {
  const row = btn.closest('.mv-env-row');
  const editor = btn.closest('.mv-editor');
  // A copy (Duplicate) has no id of its own yet: its stored rows are its source's (data-copy-from).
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

// "Show values" toggle: swap every UNTOUCHED masked input to the real stored
// value (fetched raw), and back. User-edited inputs are never clobbered in
// either direction. dataset.original tracks what "untouched" means so the
// write-only PATCH semantics keep working: a revealed raw value echoed on
// save just rewrites the same value. `fill`: the close guard's, for a swap is no change of the person's.
async function toggleModelEnvReveal(btn, fill) {
  const editor = btn.closest('.mv-editor');
  // A copy reveals its source's values (data-copy-from): the rows it shows are the source's masks.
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
    if (!status) throw new Error(refusalText(status, data, 'GET'));   // no answer; a refusal leaves the masks as they are
    if (!ok || !data.env) return;
    fill(() => {
      for (const row of rows) {
        const v = row.querySelector('.mv-env-val');
        const key = row.dataset.key;
        if (!v || !(key in data.env)) continue;
        if (v.value !== v.dataset.original) continue; // user edited — keep their text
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
// Pricing mode. A `change` listener, not the click one above: arrow-key
// navigation within a radio group changes the selection without a click.
function onModelsCostChange(ev) {
    if (!ev.target.classList || !ev.target.classList.contains('mv-cost-mode-rb')) return;
    const editorEl = ev.target.closest('.mv-editor');
    if (editorEl) applyCostMode(editorEl);
}
// Connection: mode / provider / api / reasoning
// changes re-apply the rules; switching a Copilot entry in while pricing is
// still "Trust the CLI" moves it to Free (Copilot bills requests, not tokens).
// Engine: a Codex entry takes Codex efforts and no env or connection.
function onModelsEngineChange(ev) {
  const t = ev.target;
  if (!t.classList || !t.classList.contains('mv-engine')) return;
  const editorEl = t.closest('.mv-editor');
  if (editorEl) setModelEngine(editorEl, t.value);
}
function onModelsConnChange(ev) {
    const t = ev.target;
    // The connection and its folds (the form puts them after Pricing); Pricing is in neither, so a pick there stays.
    if (!t.classList || !t.closest('.mv-conn, .mv-conn-more')) return;
    const editorEl = t.closest('.mv-editor');
    if (!editorEl) return;
    applyConnectionModeIn(editorEl);
    const conn = editorEl.querySelector('.mv-conn');
    // conn.dataset.provider: the provider it stores (OpenRouter's is openai), '' off a provider.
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

  // ── Model dialog ──────
  // One modal (#model-editor-modal > #mv-editor-host) shows the screen the flow is on: Add model's step 1 ("Where it
  // runs"), step 2's list (the import) or the model form (add, edit, Duplicate, Edit a copy). Each screen is a
  // section.card a pure module builds; showModelScreen lays it out and mounts it. `mvState.editing` / `prefill` still say
  // WHAT the form edits, `mvState.dlg` where the flow is.
  const mvEditor = { lastFocus: null };
  // Bumped on every open, close and provider change: a list or import answer carrying an older one draws nothing.
  let modelDlgSeq = 0;
  // A Save (withButton) or an import is out: Escape, Cancel, Close and the screens' own steps wait for its answer.
  const modelDialogBusy = () => !!deps.mvState.dlg?.busy || !!el.modelEditorModal?.querySelector('[data-fb-state="busy"]');
  // A form: a backdrop click never closes it; Escape asks once something changed (an env row added or removed counts,
  // and so does a form left by Back with changes). Cancel and Close close at once — never ask; a successful Save (or an
  // export) closes it too. One guard, installed once; each open hands it that open's rules (modelGuardOptions).
  const modelEditorGuard = el.modelEditorModal ? guardModal(el.modelEditorModal, {
    kind: 'form', close: () => leaveModelDialog(), discardMessage: 'This model has unsaved changes.',
  }) : null;

  /** This open's guard rules: `busy` keeps the default check (a withButton Save) beside an import in flight, and the dirty rule
   *  spans the screens (Next alone never asks, filter typing never does, form text typed before a Back still does). Escape's
   *  question names a model; Share as plugin's is the dialogs' own (`discardMessage`). */
  function modelGuardOptions(discardMessage = 'This model has unsaved changes.') {
    return {
      discardMessage,
      busy: modelDialogBusy,
      isDirty: () => modelEditorGuard.changed() || !!deps.mvState.dlg?.formDirty,
    };
  }

  /** A fresh flow state for one open of the dialog. */
  function beginModelDialog(add = {}, { baseUrl = '' } = {}) {
    const first = { where: 'signin', provider: 'copilot', engine: 'claude', ...add };
    deps.mvState.dlg = {
      screen: null, add: first, list: freshAddList(first.provider, baseUrl),
      form: null, from: null, busy: false, formDirty: false, seq: ++modelDlgSeq, engines: null,
      // "Change where it runs": the edit form's harness while step 1 shows for it (no tiles; Continue returns to the form).
      fixedEngine: '',
    };
    return deps.mvState.dlg;
  }

  /** The form, when the dialog shows it (step 2's sheets are .mv-editor too, but carry no data-mode). */
  function modelEditorEl() {
    return el.modelEditorHost ? el.modelEditorHost.querySelector('.mv-editor[data-mode]') : null;
  }

  /** Mount `card` as the dialog's screen: layoutDialog (a no-op on a card laid out before), the screen's title names the
   *  modal (aria-labelledby), then the modal shows and its guard takes this open's rules; when it already shows, the new
   *  screen is the guard's clean state (`keep`: a redraw of the same screen keeps it). `focus`: a selector, after a tick;
   *  `discardMessage`: Escape's question for this open (the model form's when not given). */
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
      try { card.querySelector(focus)?.focus({ preventScroll: true }); } catch { /* jsdom */ }
    }, 0);
  }

  /** renderModelEditor's options from the loaded catalogue: the providers, Copilot's models and every engine's efforts. */
  function modelFormOptions(d = deps.mvState.data || {}) {
    return { providers: deps.mvState.providers, copilotModels: deps.mvState.copilotModels, ...(d.codexEfforts ? { codexEfforts: d.codexEfforts } : {}), cursorEfforts: d.cursorEfforts || [], copilotEfforts: d.copilotEfforts || [], gooseEfforts: d.gooseEfforts || [], opencodeEfforts: d.opencodeEfforts || [] };
  }

  /** Mount a model form as the dialog's screen; its Back (reached through step 1) returns to `from`. */
  function showModelForm(editor, { mode, copyFrom = '', from = null } = {}) {
    const dlg = deps.mvState.dlg || beginModelDialog();
    dlg.screen = 'form';
    dlg.from = from;
    dlg.form = { mode, copyFrom, formEl: editor };
    // The shared dialog anatomy: the head (mark, title, Close) stays pinned, the Save/Cancel row too (dialog-layout.mjs).
    // A fresh form starts empty enough to type into; an edit keeps the caret out of the way.
    showModelScreen(editor, {
      head: [editor.querySelector(':scope > .mv-editor-head')],
      foot: [editor.querySelector(':scope > .mv-editor-msg'), editor.querySelector(':scope > .mv-editor-btns')],
      focus: mode === 'edit' ? '.mv-editor-btns .btn-primary' : 'input:not([type="checkbox"]):not([disabled]), select, textarea',
    });
  }

  /** The form on its own (Edit, Edit a copy): a new open of the dialog with what mvState.editing / prefill say. Edit a
   *  copy's form is drawn for where the plugin model runs (its harness, connection and env), and may take that model's
   *  own id: the global entry it saves shadows the plugin's. */
  function openModelEditorDialog() {
    if (!el.modelEditorModal || !el.modelEditorHost) return;
    const d = deps.mvState.data || { efforts: [] };
    const pre = deps.mvState.editing ? null : deps.mvState.prefill;
    const copyOpts = pre ? { where: connectionOf({ engine: pre.engine, upstream: pre.upstream, env: pre.env }).kind, takenIds: takenModelIds({ shadowing: pre.id }) } : {};
    const editor = renderModelEditor(deps.mvState.editing, d.efforts || [], { ...modelFormOptions(d), ...copyOpts });
    if (pre) {
      prefillModelEditor(editor, pre);
      // The prefill writes the id and adds env rows without an input event: Save follows them here.
      paintEditorSave(editor);
    }
    beginModelDialog();
    showModelForm(editor, { mode: deps.mvState.editing ? 'edit' : pre ? 'copy' : 'add' });
  }

  /** Closes the model dialog. Returns where a picker's Add model came from (addModelOn's { hash, onAdded }, once: a later
   *  close has none), for a save to go back to; a close that saves nothing drops it. */
  function closeModelEditorDialog() {
    if (!el.modelEditorModal || el.modelEditorModal.classList.contains('hidden')) return null;
    const back = deps.mvState.returnAfterAdd;
    deps.mvState.returnAfterAdd = null;
    el.modelEditorModal.classList.add('hidden');
    el.modelEditorHost?.replaceChildren();
    deps.mvState.editing = null; deps.mvState.prefill = null;
    // What is still out for this open (the engines, a list) finds no dialog and draws nothing.
    deps.mvState.dlg = null;
    modelDlgSeq += 1;
    try { mvEditor.lastFocus?.focus(); } catch { /* the opener may be gone */ }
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
      // The refresh drew the switch anew, and a browser may drop the focus of a control while it is off: the keyboard
      // goes back to this harness's switch, unless it moved somewhere else meanwhile.
      if (hadFocus && (!document.activeElement || document.activeElement === document.body)) {
        const next = [...(el.modelsList?.querySelectorAll('.mv-hide-builtin[data-engine]') || [])].find((n) => n.dataset.engine === engine);
        try { next?.focus({ preventScroll: true }); } catch { /* jsdom */ }
      }
    }
  }

  /** Does the side panel show a built-in of `engine` (its row comes from that harness's built-in list)? */
  function openBuiltinOf(engine) {
    const open = deps.mvState.cat.open;
    if (!open || buildModelPanel(catalogueData(), open)?.source !== 'builtin') return false;
    const lc = open.toLowerCase();
    return (deps.mvState.data?.[BUILTIN_LIST_OF[engine]] || []).some((m) => m && String(m.id).toLowerCase() === lc);
  }

  /**
   * Duplicate a global entry: a copy form drawn from it (renderModelEditor's
   * `copyFrom`), with a free id suggested. Deriving a sibling that differs in one
   * parameter is the common way a catalog grows — same endpoint, a different wire
   * id or effort set or price. The copy keeps the source's harness and connection.
   *
   * The page holds only the MASKS GET /api/models lists, never a raw value: the
   * POST names its source (`copyFrom`) and the server fills each masked echo
   * (an env value, the provider key) with the source's stored one. "Show values"
   * and a row's copy read the source's on request (data-copy-from).
   */
  function duplicateModelFlow(id) {
    const d = deps.mvState.data || {};
    const src = (d.models || []).find((m) => m.id === id);
    if (!src || !el.modelEditorModal || !el.modelEditorHost) return;
    // Every id the catalog knows — the add is rejected for colliding with ANY of
    // them, so a suggestion has to clear all four layers, not just the global one.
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
    // The dialog as it was when asked: a screen opened while the plugin answered stays (the form never replaces it).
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

  /** Share as plugin (DESIGN SHR-1): the export wizard over the user's own models, a screen of the model dialog (the
   *  page head's More menu opens it). Escape asks with the dialogs' own sentence once a box or a field changed. */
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

  /** "Export scaffold" (SHR-2): POST the dialog's wizard; on success the dialog closes and a toast says where the scaffold
   *  went and what it left out (`omitted`: a literal provider key, a secret-named header). A refusal stays in .mvx-msg. */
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
    // withButton holds the guard's busy rule while the request is out: Escape, Cancel and Close wait for the answer.
    const r = await withButton(wiz.querySelector('.mvx-export'), async () => {
      const { ok, status, data } = await jsonResult('POST', '/api/models/export-plugin', body);
      return ok ? { ok: true, data } : { ok: false, status, error: refusalText(status, data) };
    }, { busy: 'Exporting…', done: 'Exported' });
    if (r.skipped) return;
    // The answer belongs to the open that asked: a screen opened meanwhile (the page's Add model, by keyboard) stays, and a
    // refusal it can no longer show in .mvx-msg is a toast.
    const live = deps.mvState.dlg === dlg;
    if (!r.ok) return live ? say(r.error) : notify({ tone: 'err', title: failedTitle(r.status, 'Not exported', 'It may not have been exported'), detail: r.error });
    if (live) closeModelEditorDialog();
    // Its own title and detail, never splitMessage: a short folder would split the title at "Not included: …".
    const omitted = Array.isArray(r.data?.omitted) ? r.data.omitted : [];
    notify({
      tone: 'ok',
      title: `Plugin scaffold written to ${r.data?.dir}.`,
      detail: omitted.length ? `Not included: ${omitted.map((o) => `${o.what} (${o.id})`).join(', ')}.` : '',
    });
  }

  // Save shows busy → "Saved"; a missing id is a field error, a server refusal a card alert
  // above the editor's buttons; success closes the dialog and raises a toast naming the model.
  async function saveModelEditorFlow() {
    const rootEl = modelEditorEl();
    if (!rootEl) return;
    const dlg = deps.mvState.dlg;
    rootEl.querySelector('.mv-editor-btns')?.setAttribute('data-card-actions', '');
    clearFieldErrors(rootEl);
    cardAlert(rootEl, null);
    const { id, body } = collectModelEditor(rootEl);
    if (!id && !body.id) { fieldError(rootEl.querySelector('.mv-id'), 'model id is required'); return; }
    const editing = !!id;   // collectModelEditor returns an id only when editing
    const r = await withButton(rootEl.querySelector('.mv-save'), async () => {
      const { ok, status, data } = await jsonResult(editing ? 'PATCH' : 'POST', editing ? `/api/models/${encodeURIComponent(id)}` : '/api/models', body);
      return ok ? { ok: true } : { ok: false, status, error: refusalText(status, data) };
    }, editing ? {} : { done: 'Added' });
    if (r.skipped) return;
    // The answer belongs to the open that asked: a screen opened meanwhile (the page's Add model, by keyboard) stays.
    const live = deps.mvState.dlg === dlg;
    if (!r.ok) {
      // A copy whose source was deleted meanwhile is refused for as long as it echoes a mask (collectModelEditor sends
      // copyFrom only then): say what gets it saved.
      const detail = /^unknown model to copy from /.test(r.error) ? 'The model this copies was removed. Type the values it masked, then Add.' : r.error;
      const title = editing ? failedTitle(r.status) : failedTitle(r.status, 'Not added', 'It may not have been added');
      if (!live) { notify({ tone: 'err', title, detail }); return; }
      cardAlert(rootEl, { title, detail });
      // withButton turned Save back on: what the form holds now (an id cleared, a refused row typed meanwhile) decides.
      paintEditorSave(rootEl);
      return;
    }
    // Saved work is no longer unsaved work: the dialog closes without asking.
    const back = live ? closeModelEditorDialog() : null;
    await refreshModelsEverywhere();
    // Opened from a picker on another page (the chat): back there, where the picker now lists the new model.
    if (back && !editing) {
      returnAfterAdd(back, [body.id]);
      notify({ tone: 'ok', title: `Model added: ${body.id}.` });
      return;
    }
    // A new model shows where it landed: every narrowing cleared, its group unfolded, its side panel open. After
    // the reload: the panel is built from the loaded catalogue, which did not hold the id before.
    if (!editing) openModelFromAddress(body.id);
    setModelsMsg(editing ? 'Model saved.' : 'Model added.', 'ok');
  }

  /** The model dialog's buttons, whichever screen shows them (one delegation on the modal). */
  function onModelDialogClick(ev) {
    const t = ev.target.closest('button');
    if (!t || !el.modelEditorModal.contains(t)) return;
    const c = t.classList;
    if (c.contains('mv-cancel') || c.contains('mvx-cancel') || c.contains('mdl-close')) { modelEditorGuard?.cancel(); return; }
    // A Save or an import is out: every screen stays as it is (a synthetic click reaches a disabled button too).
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

  /** Step 2's own changes: the provider (a new list), a tick or select-all (the foot's count), OpenRouter's filters. */
  function onModelDialogChange(ev) {
    const t = ev.target;
    const card = t && t.closest ? t.closest('.mdl-add[data-step="2"]') : null;
    if (!card) return;
    if (t.classList.contains('mdl-add-provider')) changeAddProvider(t);
    else if (t.classList.contains('mvi-all')) {
      const sheet = t.closest('.mvi');
      // Select-all means what is ON SCREEN: ticking a row the filter hides would import a surprise.
      if (sheet) for (const c of sheet.querySelectorAll('tbody tr:not(.is-filtered) .mvi-cb')) { if (!c.disabled) c.checked = t.checked; }
      paintAddTicks(card);
    } else if (t.classList.contains('mvi-cb')) paintAddTicks(card);
    else if (t.closest('.mvi-or-filters')) { applyAddFilter(card); paintAddTicks(card); }
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    // The model dialog: every screen's buttons, the form's own changes, step 2's filter and its address's Enter.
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
