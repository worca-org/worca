// ui/public/models/models-page.mjs — the Models page: the Catalogue with its side panel, and the Jobs and Providers tabs beside
// it. It holds what the page read (`mvState`) and hands it to its parts.
import { copyFromButton } from '../copy-button.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { BUTTON_DONE_MS, feedbackIcon } from '../feedback.mjs';
import { engineLock } from '../engine-locks.mjs';
import { modelsHash, paintModelsTabs, parseModelsParam, renderModelsTabs } from './page-tabs.mjs';
import { toggleProviderRow } from './providers-tab.mjs';
import { buildCatalogue, buildModelPanel, CATALOGUE_VIEW_DEFAULT, catalogueFolded } from './catalogue-model.mjs';
import { renderCatalogue, renderModelPanel } from './catalogue-view.mjs';
import { loadCredentials } from '../credential-badges.mjs';
import { engineLabel, MODEL_ENGINE_NAMES } from '../../../src/shared/engine-switch.mjs';
import { plural } from '../../../src/shared/text.mjs';
import { deleteRefsSummary } from '../models-view.mjs';
import { openMenu } from '../workflows/menu.mjs';
import { createModelDialog, freshAddList } from './model-dialog.mjs';
import { addEngineLocks, createAddModelFlow } from './add-model-flow.mjs';
import { createJobsController } from './jobs-controller.mjs';
import { createProvidersController } from './providers-controller.mjs';
import { focusTwin } from './focus-twin.mjs';
import { reportStatus } from '../page-util.mjs';
import { markFound, wentOn } from '../shell/jump-to.mjs';

// The Catalogue's controls a draw makes anew. A repaint nobody asked for (the engines answer, another tab's
// settings-changed, a window focus) hands the keyboard back to the same control, and the search its caret.
const CAT_FOCUS_CLASSES = ['mv-search', 'mdl-source', 'filter-chip', 'mdl-show-all', 'mdl-grp-toggle', 'mdl-grp-more', 'mdl-row',
  'mdl-fix', 'mv-hide-builtin', 'mdl-side-close', 'mdl-act', 'mdl-act-more', 'mdl-copy-id', 'mdl-use'];
/** What tells a control from its look-alikes: its class, its group's harness and its own data-* keys (dataset compares only). */
const catFocusKey = (n) => {
  const cls = CAT_FOCUS_CLASSES.find((c) => n.classList.contains(c));
  return cls ? JSON.stringify([cls, n.closest('.mdl-grp[data-engine]')?.dataset.engine || '', n.dataset.id || '',
    n.dataset.filter || '', n.dataset.engine || '', n.dataset.row || '', n.dataset.act || '']) : '';
};

/** Test reads "Testing…" with the spinner while it runs, then "Works" for BUTTON_DONE_MS, the look withButton
 *  paints (action-feedback.css keys on data-fb-state). Painted from `mvState.tests`, so a panel drawn anew mid-test
 *  shows it too; the answer itself stays on the result line. */
function paintTestLabel(btn, t) {
  const state = t.busy ? 'busy' : t.done ? 'done' : '';
  if ((btn.dataset.fbState || '') === state) return;
  if (state) btn.dataset.fbState = state; else delete btn.dataset.fbState;
  btn.classList.toggle('is-busy', state === 'busy');
  btn.classList.toggle('is-done', state === 'done');
  if (state === 'busy') btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy');
  const doc = btn.ownerDocument;
  if (state === 'busy') {
    const spin = doc.createElement('span');
    spin.className = 'btn-spin';
    spin.setAttribute('aria-hidden', 'true');
    btn.replaceChildren(spin, 'Testing…');
  } else if (state === 'done') {
    btn.replaceChildren(feedbackIcon(doc, 'ok', 'btn-ic'), 'Works');
  } else {
    btn.replaceChildren('Test');
  }
}

/** A catalog row's "needs sign-in" goes to the Providers tab and lands on the row: the route's reveal unfolds it,
 *  flashes it and focuses its sign-in or key (revealProviderRow). */
function goToProviders(provider) {
  location.hash = modelsHash('providers', provider);
}

/** The Jobs block a "Used by" row opens, by the use's kind (catalogue-model.mjs panelUses). */
const USE_JOBS_PART = Object.freeze({ role: 'roles', step: 'steps', helper: 'helpers', design: 'design' });
// '#models/model/<id>': the catalogue row a top bar search pick names (settings-index.mjs addonEntriesFrom).
function modelParamId(param) {
  if (!param.startsWith('model/') || param.length <= 6) return '';
  try { return decodeURIComponent(param.slice(6)); } catch { return ''; }
}
// Where a link to a provider row puts the cursor: the Copilot sign-in, else the key, else the first field (an info tip
// is no field), else the first button. Never a control the row body hides (Advanced, a speech server's fields), nor,
// under the credential broker, one it hides (keys, the Copilot sign-in, sign-out and usage, Test connection).
function providerRevealTarget(row) {
  const broker = !!row.closest('.mv-providers--broker');
  const usable = (c) => {
    if (c.classList.contains('info-tip')) return false;
    const hidden = c.closest('[hidden]');
    if (hidden && row.contains(hidden)) return false;
    return !broker || !(c.matches('.mv-cp-signin, .mv-cp-signout, .mv-cp-quota-refresh, .mv-pv-test') || c.closest('.mv-field')?.querySelector('.mv-pv-key'));
  };
  const first = (sel) => [...row.querySelectorAll(sel)].find(usable) || null;
  return first('.mv-cp-signin') || first('.mv-pv-key') || first('input, select, textarea') || first('button');
}

export function createModelsView({ host: el, deps }) {
  const {
    showView, JOBS_PART_OF, currentView, state, parseHash, views, returnAfterAdd, openSetup, testModelRow,
    confirmModal, refreshFreeDaily, testFlow, readyEngines, selectedProjectPath, loadConfig, loadRunDefaults,
    pageEscapeYields, hideInfoTip, loadSettings,
  } = deps;
  const life = new window.AbortController();   // ends with destroy()

  const modelDialog = createModelDialog({
    host: el,
    deps: {
      leaveModelDialog: (...a) => leaveModelDialog(...a), takenModelIds: (...a) => takenModelIds(...a), setModelsMsg: (...a) => setModelsMsg(...a),
      refreshModelsEverywhere: (...a) => refreshModelsEverywhere(...a), closeModelPanel: (...a) => closeModelPanel(...a),
      catalogueData: (...a) => catalogueData(...a), returnAfterAdd: (...a) => returnAfterAdd(...a),
      openModelFromAddress: (...a) => openModelFromAddress(...a), showRewhereStep: (...a) => showRewhereStep(...a),
      addStep1Next: (...a) => addStep1Next(...a), listAddModels: (...a) => listAddModels(...a), addManualForm: (...a) => addManualForm(...a),
      modelDialogBack: (...a) => modelDialogBack(...a), addFixFlow: (...a) => addFixFlow(...a), applyAddPreset: (...a) => applyAddPreset(...a),
      importAddModelsFlow: (...a) => importAddModelsFlow(...a), paintAddTicks: (...a) => paintAddTicks(...a),
      applyAddFilter: (...a) => applyAddFilter(...a), changeAddProvider: (...a) => changeAddProvider(...a),
      get mvState() { return mvState; },
    },
  });
  const {
    modelEditorGuard, beginModelDialog, modelEditorEl, showModelScreen, modelFormOptions, showModelForm, openModelEditorDialog, closeModelEditorDialog,
    saveHideBuiltinModels, duplicateModelFlow, editPluginCopyFlow, openShareDialog,
  } = modelDialog;

  const addModelFlow = createAddModelFlow({
    host: el,
    deps: {
      showView,
      beginModelDialog: (...a) => beginModelDialog(...a), showModelScreen: (...a) => showModelScreen(...a),
      modelEditorEl: (...a) => modelEditorEl(...a), showModelForm: (...a) => showModelForm(...a), freshAddList: (...a) => freshAddList(...a),
      modelFormOptions: (...a) => modelFormOptions(...a), closeModelEditorDialog: (...a) => closeModelEditorDialog(...a),
      openSetup: (...a) => openSetup(...a), goToProviders: (...a) => goToProviders(...a), returnAfterAdd: (...a) => returnAfterAdd(...a),
      setModelsMsg: (...a) => setModelsMsg(...a), refreshModelsEverywhere: (...a) => refreshModelsEverywhere(...a),
      currentModelsTab: (...a) => currentModelsTab(...a), showAllModels: (...a) => showAllModels(...a),
      get mvState() { return mvState; }, get modelEditorGuard() { return modelEditorGuard; }, get modelDlgSeq() { return modelDialog.modelDlgSeq; },
      set modelDlgSeq(v) { modelDialog.modelDlgSeq = v; },
    },
  });
  const {
    takenModelIds, openAddModelDialog, showRewhereStep, addStep1Next, paintAddTicks, applyAddFilter, listAddModels, changeAddProvider, addManualForm,
    modelDialogBack, leaveModelDialog, addFixFlow, applyAddPreset, importAddModelsFlow, openAddFromProviders,
  } = addModelFlow;

  const jobsTab = createJobsController({
    host: el,
    deps: {
      syncRunEngine: (...a) => syncRunEngine(...a), addEngineLocks: (...a) => addEngineLocks(...a), currentModelsTab: (...a) => currentModelsTab(...a),
      testModelRow: (...a) => testModelRow(...a), setDefaultRunEngine: (...a) => setDefaultRunEngine(...a),
      get mvState() { return mvState; }, get JOBS_PART_OF() { return JOBS_PART_OF; },
    },
  });
  const { loadJobs, repaintJobs, revealJobsPart } = jobsTab;

  const providersTab = createProvidersController({
    host: el,
    deps: {
      currentView,
      refreshFreeDaily: (...a) => refreshFreeDaily(...a), currentModelsTab: (...a) => currentModelsTab(...a),
      setModelsMsg: (...a) => setModelsMsg(...a), renderModelsViewBody: (...a) => renderModelsViewBody(...a),
      refreshModelsEverywhere: (...a) => refreshModelsEverywhere(...a), confirmModal: (...a) => confirmModal(...a), testFlow: (...a) => testFlow(...a),
      openAddFromProviders: (...a) => openAddFromProviders(...a),
      get mvState() { return mvState; },
    },
  });
  const { setProvidersMsg, renderProvidersViewBody, paintProvidersTab, repaintProviders, providerRoot } = providersTab;
  // The Models page's tab strip (Catalogue, Jobs, Providers; models/page-tabs.mjs). Mounted here, long before the boot
  // route, so a reload on a #models… address paints a strip that is there. Every paint uses this node: the strip is
  // built at runtime, so nothing looks it up by its id.
  const modelsTabsNav = renderModelsTabs(document, {});
  // The tab the Models page showed last: when showView runs the hash already names the new one, so only this tells a
  // tab change from a repaint.
  let modelsTabShown = '';
  // The number of the newest loadModelsView call and its promise: an older call writes nothing and resolves after it.
  let modelsLoadSeq = 0;
  let modelsLoadNewest = null;
  // The number of the newest Models page entry: only its post-load paint and reveals run.
  let modelsEntrySeq = 0;

  // ---------------------------------------------------------------------------
  // Models view. Global catalog CRUD over
  // /api/models; the selected project's legacy custom models are listed with a
  // Promote action. The editor renders inline at the top of the list; env values
  // arrive MASKED and are write-only (unchanged masked echoes mean "keep").
  // ---------------------------------------------------------------------------
  const mvState = {
    data: null, editing: null, prefill: null,
    // Model bridge: the Providers tab payload, an
    // in-flight Copilot sign-in, the import sheet and its list, and Copilot's
    // models list for the editor's datalist (fetched once per view load when
    // connected; empty otherwise). agyVariants: the Antigravity models held once per effort (GET /api/models/agy-variants).
    // Importing is step 2 of Add model: its state lives in `dlg`, not here. copilotModels stays —
    // it feeds the editor's upstream-id datalist. justImported filters the list to what just landed.
    // openEditorOnLoad: Add model's options ({ where, engine }) from a picker on another page, opened once the catalog is here.
    // returnAfterAdd: { hash, onAdded } of a picker's Add model on another page (addModelOn, through openAddModelDialog's
    // `back`); the dialog's close hands it to a save, or goes back there on a cancel.
    agyVariants: [], providers: null, signIn: null, copilotModels: [], justImported: null, openEditorOnLoad: null, returnAfterAdd: null,
    // The model dialog while it is open (one modal, one screen at a time), else null:
    // { screen: 'step1'|'list'|'form'|'share', add: { where, provider, engine }, list: { provider, baseUrl, apiKey, ticked: Set,
    //   filter, payload: { endpoint, data, baseUrl, apiKey } | null } (provider: whose list it is; baseUrl/apiKey: what the
    //   screen holds, redrawn; payload: the last list that answered, with the address and key it was asked with),
    //   form: { mode, copyFrom, formEl } | null, from: 'step1'|'list'|null (where the form's Back goes), busy (an import is
    //   out), formDirty (a form left with changes), seq (late answers of another open, provider or screen are dropped),
    //   engines (GET /api/engines' rows for the harness tiles; null until it answers) }.
    dlg: null,
    // The Providers tab's unfolded rows, by row name: kept through every redraw (a head click, a link, a failure).
    pvOpen: {},
    // The Catalogue's view state, kept for the session (catalogue-model.mjs): the search, one chip, the Source select,
    // which harness groups are folded (the default harness starts open, the others folded) and the row the side panel shows.
    // A copy: the default is frozen. `count` is the listed models (the tab's pill; null until the catalogue drew) and
    // `runEngine` the default harness for new runs (GET /api/settings; null reads as Claude Code).
    cat: { ...CATALOGUE_VIEW_DEFAULT, fold: { ...CATALOGUE_VIEW_DEFAULT.fold } }, count: null, runEngine: null,
    // The side panel's Test by lower-cased id: { busy, text, err }. A repaint while it runs draws the panel anew
    // and the new one still reads "Testing…" with Test off; a finished answer stays while that model's panel shows.
    tests: new Map(),
    // The Jobs tab, kept for the session: the harness it shows (null until the first load picks the
    // default; a "Used by" press may set it first), the draft by setting id ({ model?, effort? }, null = cleared), each
    // card's Show all, the rows an Override pick revealed, the last reads (GET /api/settings, /api/config's catalogue
    // and steps as { catalog, steps }, GET /api/engines' rows or null), whether a read ever drew the tab and whether a
    // Save is out (its POST not answered yet).
    jobs: { engine: null, draft: {}, showAll: { steps: false, helpers: false }, revealed: new Set(), settings: null, config: null, engines: null, loaded: false, saving: false },
  };

  function setModelsMsg(text, kind) {
    reportStatus(el.modelsMsg, 'form-msg', text, kind);
  }

  /** What the Catalogue's view model reads (catalogue-model.mjs): the GET /api/models body with every list defaulted (a
   *  partial body still draws), its `providers` (the server's list of names) REPLACED by the GET /api/providers payload
   *  (null while unknown, so no provider state is claimed), and the page's own facts: the selected project's models, the
   *  engines (from readyEngines' 60 s cache; null until it answered, so no "Not ready" is claimed), the default harness
   *  for new runs, the broker's locks and the ids just imported. */
  function catalogueData() {
    const d = mvState.data || {};
    const list = (x) => (Array.isArray(x) ? x : []);
    const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
    const pp = selectedProjectPath();
    const ready = readyEngines(repaintCatalogue);
    return {
      ...d,
      models: list(d.models), plugin: list(d.plugin), policy: list(d.policy),
      predefined: list(d.predefined), codex: list(d.codex), copilot: list(d.copilot),
      uses: obj(d.uses), hiddenBuiltins: obj(d.hiddenBuiltins),
      agyVariants: mvState.agyVariants,
      providers: mvState.providers ?? null,
      legacy: pp ? list(state.config?.customModels) : [],
      projectName: pp ? pp.split('/').pop() : '',
      // The raw rows, so a not-ready head words its cause (harness-state.mjs); one the answer leaves out is not ready.
      engines: ready === null ? null : MODEL_ENGINE_NAMES.map((name) => (deps.engineReadyRows || []).find((r) => r && r.name === name)
        || { name, ready: ready.includes(name) }),
      runEngine: mvState.runEngine,
      engineLocks: MODEL_ENGINE_NAMES.filter((name) => engineLock(name) !== null).map((name) => ({ name, reason: 'Off while the credential broker is on' })),
      justImported: mvState.justImported ?? null,
    };
  }

  /** readyEngines' waiter: one function, so the waiters' Set holds it once however often the list draws meanwhile. */
  function repaintCatalogue() { renderModelsViewBody(); }

  function renderModelsViewBody() {
    if (!el.modelsList) return;
    const refocus = [el.modelsList, el.modelPanelHost].map((host) => focusTwin(host, catFocusKey));
    const data = catalogueData();
    const vm = buildCatalogue(data, mvState.cat);
    // The tab's pill counts the listed models once the catalogue loaded; nothing before.
    mvState.count = mvState.data ? vm.count : null;
    // Providers is a tab of its own: as a card at 1000+px it buried the catalog it unlocks. Importing, the model
    // form and Share as plugin are screens of the model dialog: the list holds the Catalogue alone.
    const { query, filter, source } = mvState.cat;
    el.modelsList.replaceChildren(renderCatalogue(vm, { doc: document, query, filter, source }));
    paintModelPanel(data);
    for (const give of refocus) give();
    paintModelsTabs(modelsTabsNav, { active: modelsTabShown || 'catalogue', count: mvState.count });
  }

  /** The side panel of the open row into #model-panel-host; an id the loaded catalogue no longer holds closes it. */
  function paintModelPanel(data = catalogueData()) {
    if (!el.modelPanelHost) return;
    const panel = mvState.cat.open ? buildModelPanel(data, mvState.cat.open) : null;
    if (!panel && mvState.data) mvState.cat.open = null;
    const node = panel ? renderModelPanel(panel, { doc: document }) : null;
    // A finished Test answer belongs to the panel that shows it: one opened again starts clean.
    const shown = panel ? String(panel.id).toLowerCase() : '';
    for (const [lc, t] of mvState.tests) { if (!t.busy && lc !== shown) mvState.tests.delete(lc); }
    if (node) el.modelPanelHost.replaceChildren(node);
    else el.modelPanelHost.replaceChildren();
    if (node) paintModelTest(shown);
  }

  // A Test button this page turned off for a running test (and so turns on again), as opposed to one drawn off.
  const heldTestButtons = new WeakSet();
  /** The panel's Test button and result line from `mvState.tests`, when the panel on screen shows `lc`. */
  function paintModelTest(lc) {
    const open = mvState.cat.open;
    if (typeof open !== 'string' || open.toLowerCase() !== lc) return;
    const t = mvState.tests.get(lc);
    const btn = el.modelPanelHost?.querySelector('.mdl-act[data-act="test"]');
    const out = el.modelPanelHost?.querySelector('.mdl-test-result');
    if (btn && t?.busy && !btn.disabled) { btn.disabled = true; heldTestButtons.add(btn); }
    if (btn && !t?.busy && heldTestButtons.has(btn)) { btn.disabled = false; heldTestButtons.delete(btn); }
    if (btn && t) paintTestLabel(btn, t);
    if (out && t) {
      out.textContent = t.text;
      out.className = `mdl-test-result hint${t.err ? ' err' : ''}`;
    }
  }

  /** The row of `id` in the drawn list: in `engine`'s group when given, else its first (a dataset compare, ignoring case
   *  as ids do). */
  function modelRowEl(id, engine = '') {
    if (!el.modelsList || !id) return null;
    const lc = String(id).toLowerCase();
    const rows = [...el.modelsList.querySelectorAll('.mdl-grp[data-engine] .mdl-row[data-id]')].filter((n) => n.dataset.id.toLowerCase() === lc);
    return rows.find((n) => !engine || n.closest('.mdl-grp')?.dataset.engine === engine) || rows[0] || null;
  }

  /** Every settings read lands here: the Catalogue's "Default" chip and its group menus follow the default harness. */
  function syncRunEngine(data) {
    const runEngine = (data && data.runEngine) || null;
    if (runEngine !== mvState.runEngine) {
      mvState.runEngine = runEngine;
      if (mvState.data) renderModelsViewBody();
    }
  }

  /** Reads the catalogue and the providers into mvState and draws the Catalogue. Each call takes a number and the
   *  newest one wins (an entry, a window focus, refreshModelsEverywhere): an older call writes no payload and no line,
   *  and resolves false once the newest call has written, so its caller acts on the newest state or not at all.
   *  Resolves true when this call wrote. An older call therefore settles only when the newest one does. */
  function loadModelsView() {
    const seq = ++modelsLoadSeq;
    return (modelsLoadNewest = readModelsView(seq));
  }

  async function readModelsView(seq) {
    if (!el.modelsList) return false;
    setModelsMsg('');
    try {
      // A selected project's team policy decides what its pickers hide (hiddenBuiltins): the catalogue asks for it.
      const pp = selectedProjectPath();
      const [res, pres, agy] = await Promise.all([
        jsonResult('GET', pp ? `/api/models?projectDir=${encodeURIComponent(pp)}` : '/api/models'), jsonResult('GET', '/api/providers'),
        jsonResult('GET', '/api/models/agy-variants'), loadCredentials(),
      ]);
      if (!res.status || !pres.status) throw new Error(refusalText(0, null, 'GET'));   // no answer to one: what both hold stays
      if (seq !== modelsLoadSeq) return modelsLoadNewest.then(() => false);
      // The Providers tab's payload first, so a failed catalogue read still lets that tab draw. A failed read
      // says so on the tab's own line and leaves the payload null (the tab then draws no card).
      mvState.providers = pres.ok ? pres.data : null;
      if (!pres.ok) setProvidersMsg(refusalText(pres.status, pres.data), 'err-inline');
      else setProvidersMsg('');
      if (!res.ok) { setModelsMsg(refusalText(res.status, res.data), 'err-inline'); return true; }
      mvState.data = res.data;
      mvState.agyVariants = agy.ok && Array.isArray(agy.data.groups) ? agy.data.groups : [];
      renderModelsViewBody();
      // The Jobs tab's pickers list /api/config and its Test buttons read the catalogue's testable ids: it re-reads (a
      // window focus re-reads the catalogue there), with no readiness preflight.
      if (mvState.jobs.loaded && currentModelsTab() === 'jobs') void loadJobs({ engines: false });
      // "+ Add model…" from a picker on another page: Add model opens once the catalog is here.
      if (mvState.openEditorOnLoad) { const add = mvState.openEditorOnLoad; mvState.openEditorOnLoad = null; openAddModelDialog(add); }
      // Copilot's models feed the editor's upstream-id datalist; fetched in the
      // background when connected so the view never waits on GitHub.
      if (mvState.providers?.copilot?.connected && !mvState.copilotModels.length) {
        void jsonResult('GET', '/api/providers/copilot/models').then(({ data }) => {
          if (Array.isArray(data.models)) mvState.copilotModels = data.models;
        });
      }
      return true;
    } catch (e) {
      if (seq !== modelsLoadSeq) return modelsLoadNewest.then(() => false);
      setModelsMsg(e.message, 'err-inline');
      setProvidersMsg(e.message, 'err-inline');
      return true;
    }
  }

  // Any catalog mutation must repaint BOTH surfaces: this view and the composer's
  // model dropdowns (state.models comes from /api/config).
  async function refreshModelsEverywhere() {
    const newest = await loadModelsView();
    // The Providers tab shares mvState.providers with the catalog: a sign-in, a key or a cap that
    // just changed must show on whichever of the two the user is looking at. A newer load (a window
    // focus) that overtook this one wrote the newest state but never draws over a card on screen, so
    // the card follows it here when what it shows differs (an entry that drew it already keeps it).
    if (currentModelsTab() === 'providers') { if (newest) renderProvidersViewBody(); else paintProvidersTab(); }
    // The Jobs tab's pickers list /api/config's catalogue: a model added or removed shows there too.
    if (mvState.jobs.loaded) void loadJobs({ engines: false });
    try { await loadConfig(selectedProjectPath() || ''); } catch { /* dropdowns refresh best-effort */ }
  }

  /** Resolves true once the DELETE went through, else false. The side panel on `id` closes before the reload, so it
   *  closes even when the reload still lists the id. */
  async function deleteModelFlow(id) {
    const read = await jsonResult('GET', `/api/models/${encodeURIComponent(id)}/refs`);
    const refs = read.ok ? read.data : null;   // best-effort: without it the confirm still names the model
    const ok = await confirmModal({
      title: refs && refs.predefinedShadow ? 'Remove override' : 'Delete model',
      // A failed preview counts nothing, so it claims no count either way.
      message: refs ? deleteRefsSummary(id, refs) : `Delete model "${id}"? Jobs that use it will be cleared.`,
      confirmLabel: refs && refs.predefinedShadow ? 'Remove override' : 'Delete',
    });
    if (!ok) return false;
    try {
      const data = await jsonFetch('DELETE', `/api/models/${encodeURIComponent(id)}`);
      // The entry is gone either way; a job clear that failed comes back as `warning`.
      setModelsMsg(data.warning || 'Deleted.', data.warning ? 'warn' : 'ok');
      if (typeof mvState.cat.open === 'string' && mvState.cat.open.toLowerCase() === String(id).toLowerCase()) mvState.cat.open = null;
      await refreshModelsEverywhere();
      return true;
    } catch (e) {
      setModelsMsg(e.message, 'err');
      return false;
    }
  }

  async function promoteModelFlow(id) {
    const projectDir = selectedProjectPath();
    if (!projectDir) return;
    try {
      await jsonFetch('POST', '/api/models/promote', { projectDir, id });
      setModelsMsg(`"${id}" is now global.`, 'ok');
      await refreshModelsEverywhere();
    } catch (e) {
      setModelsMsg(e.message, 'err');
    }
  }

  /** Merge an Antigravity model's effort-variant entries into one (POST /api/models/agy-merge) after a confirmation. It
   *  reads the banner button's data-* (catalogue-view.mjs), so every value is text and `baseExists` is '1' or absent. */
  async function mergeAgyVariantsFlow({ base, name, count, variants, baseExists, uses, efforts, loses }) {
    const jobs = Number(uses);
    const removed = Number(variants);
    // With a base entry the variants merge into it ("Merge 1 effort variant of …"); without one the entries become one model.
    const what = baseExists
      ? `Merge ${plural(removed, 'effort variant')} of ${name} into the model "${base}", which then has efforts ${efforts}?`
      : `Merge ${count} ${name} entries into one model "${base}" with efforts ${efforts}?`;
    const them = removed === 1 && baseExists ? 'it' : 'them';
    const kept = jobs === 1 ? `1 job that uses ${them} keeps its effort.` : jobs ? `${jobs} jobs that use ${them} keep their effort.` : '';
    const ok = await confirmModal({ title: 'Merge Antigravity entries', message: [what, kept, loses].filter(Boolean).join(' '), confirmLabel: 'Merge' });
    if (!ok) return;
    try {
      const done = await jsonFetch('POST', '/api/models/agy-merge', { base });
      await loadModelsView();   // the reload clears the message line, so the result is set after it
      setModelsMsg(`Merged into ${done.base}: ${plural(done.removed.length, 'entry', 'entries')} removed, ${plural(done.rewrittenPicks, 'job')} moved.`, '');
    } catch (e) {
      setModelsMsg(e.message, 'err-inline');
    }
  }

  // Live connectivity check — explicit user action -> POST /api/models/:id/test
  // (mirrors the chat-test handler). The state lives in `mvState.tests`, so a panel drawn
  // anew meanwhile still shows it; it paints the panel's own Test and result line instead of
  // repainting the view (an open editor survives the round trip), and only while that panel shows `id`.
  async function testModelFlow(id) {
    const lc = String(id).toLowerCase();
    if (mvState.tests.get(lc)?.busy) return;                              // one test per model at a time
    const paint = (text, { busy = false, err = false, done = false } = {}) => {
      // An answer no panel shows is dropped: a panel of this model opened later starts clean.
      const open = mvState.cat.open;
      if (!busy && (typeof open !== 'string' || open.toLowerCase() !== lc)) { mvState.tests.delete(lc); return; }
      mvState.tests.set(lc, { busy, text, err, done });
      paintModelTest(lc);
    };
    // "Works" is a beat on the button; the answer stays on the line under it.
    const settleDone = () => {
      const t = mvState.tests.get(lc);
      if (!t?.done) return;
      mvState.tests.set(lc, { ...t, done: false });
      paintModelTest(lc);
    };
    paint('', { busy: true });
    try {
      const data = await jsonFetch('POST', `/api/models/${encodeURIComponent(id)}/test`);
      if (data.ok) {
        paint(`Replied: ${data.text}`, { done: true });
        setTimeout(settleDone, BUTTON_DONE_MS)?.unref?.();
        return;
      }
      paint(`${data.hint || data.message}`, { err: true });
    } catch (e) {
      paint(e.status === 0 ? refusalText(0, null, 'GET') : e.message, { err: true });   // a test stores nothing: it can simply run again
    }
  }

  // The catalog list's own changes (the hide switches, the Source); the model dialog has its own below.
  function onModelsListChange(ev) {
    const t = ev.target;
    if (!t || !t.classList) return;
    if (t.classList.contains('mv-hide-builtin')) saveHideBuiltinModels(t);
    else if (t.classList.contains('mdl-source')) {
      mvState.cat.source = t.value || 'any';
      redrawCatalogue((root) => root.querySelector('.mdl-source'));
    }
  }

  /** The Catalogue's search: typing narrows; the redrawn field keeps the focus and the caret (renderModelsViewBody). */
  function onModelsToolbar(ev) {
    const t = ev.target;
    if (!t || !t.classList) return;
    if (t.classList.contains('mv-search')) {
      mvState.cat.query = t.value;
      renderModelsViewBody();
    }
  }

  /** Redraw the Catalogue, then focus the control `find(list)` names again (the click's own button was drawn anew). */
  function redrawCatalogue(find) {
    renderModelsViewBody();
    const next = el.modelsList && find(el.modelsList);
    try { next?.focus({ preventScroll: true }); } catch { /* jsdom */ }
  }

  /** The Catalogue's own buttons: a chip picks a filter, Show all clears every narrowing, a group head folds or unfolds
   *  its harness, its More opens the group menu, a banner's Merge makes an Antigravity model's entries one, a sub-group's
   *  fix goes where the fix is, a row opens its side panel (the same row again closes it). */
  function onModelsToolbarClick(t) {
    if (t.classList.contains('mdl-agy-merge-go')) {
      void mergeAgyVariantsFlow(t.dataset);
      return true;
    }
    if (t.classList.contains('filter-chip') && t.closest('.mv-filters')) {
      const key = t.dataset.filter || 'all';
      mvState.cat.filter = key;
      redrawCatalogue((root) => [...root.querySelectorAll('.mv-filters .filter-chip[data-filter]')].find((n) => n.dataset.filter === key));
      return true;
    }
    if (t.classList.contains('mdl-show-all')) {
      showAllModels();
      redrawCatalogue((root) => root.querySelector('.mv-search'));
      return true;
    }
    const engine = t.closest('.mdl-grp[data-engine]')?.dataset.engine || '';
    if (t.classList.contains('mdl-grp-toggle') && engine) {
      const fold = mvState.cat.fold;
      mvState.cat.fold = { ...fold, [engine]: !catalogueFolded(fold, engine, mvState.runEngine) };
      redrawCatalogue((root) => [...root.querySelectorAll('.mdl-grp[data-engine]')].find((n) => n.dataset.engine === engine)?.querySelector('.mdl-grp-toggle'));
      return true;
    }
    if (t.classList.contains('mdl-grp-more') && engine) {
      openGroupMenu(t, engine);
      return true;
    }
    if (t.classList.contains('mdl-fix') && t.dataset.row) {
      // Copilot signs in inside the setup assistant; a key is set on its Providers row.
      if (t.dataset.row === 'copilot') openSetup({ entry: 'fix', step: 'models' });
      else goToProviders(t.dataset.row);
      return true;
    }
    if (t.classList.contains('mdl-row') && t.dataset.id) {
      const id = t.dataset.id;
      const open = mvState.cat.open;
      mvState.cat.open = typeof open === 'string' && open.toLowerCase() === id.toLowerCase() ? null : id;
      redrawCatalogue(() => modelRowEl(id, engine));
      return true;
    }
    return false;
  }

  /** A harness group's More menu (CAT-4): "Default for new runs", ticked on the default, off while not ready or locked. */
  function openGroupMenu(anchor, engine) {
    const g = buildCatalogue(catalogueData(), mvState.cat).groups.find((x) => x.engine === engine);
    if (!g) return;
    openMenu({ doc: document, anchor, align: 'end', label: `More for ${g.name}`, items: [{
      label: 'Default for new runs', checked: g.isDefault, disabled: !g.canDefault, hint: g.defaultHint,
      onSelect: () => { void setDefaultRunEngine(engine); },
    }] });
  }

  /** Make `engine` the default for new runs (the user's own `runEngine`), then say so and mark its group. Resolves true
   *  once it is saved (the Jobs tab then marks its button), else undefined. */
  async function setDefaultRunEngine(engine) {
    try {
      await jsonFetch('POST', '/api/settings', { runEngine: engine });
      mvState.runEngine = engine;
      // New run re-reads its defaults only on a project change or a broadcast while it shows: re-read them now, so the
      // form opened next starts on this engine (an engine the person already picked there stays, as loadRunDefaults keeps).
      void loadRunDefaults(state.runTarget === 'workspace' ? '' : (state.projectDir || ''));
      setModelsMsg(`${engineLabel(engine)} is the default for new runs`, 'ok');
      renderModelsViewBody();
      return true;
    } catch (e) {
      setModelsMsg(e.message, 'err');
    }
  }

  /** Close the side panel: no open row, an empty host, no row marked; `focusRow` puts the focus on the row it showed. */
  function closeModelPanel({ focusRow = false } = {}) {
    const id = mvState.cat.open;
    mvState.cat.open = null;
    el.modelPanelHost?.replaceChildren();
    renderModelsViewBody();
    if (focusRow && id) {
      try { modelRowEl(id)?.focus({ preventScroll: true }); } catch { /* jsdom */ }
    }
  }

  /** The side panel's buttons. Every action acts on the open row's model, by its own id. */
  function onModelPanelClick(ev) {
    const t = ev.target.closest('button');
    if (!t || !el.modelPanelHost.contains(t)) return;
    if (t.classList.contains('mdl-side-close')) { closeModelPanel({ focusRow: true }); return; }
    const panel = mvState.cat.open ? buildModelPanel(catalogueData(), mvState.cat.open) : null;
    if (!panel) return;
    const id = panel.id;
    if (t.classList.contains('mdl-copy-id')) void copyFromButton(t, id);
    else if (t.classList.contains('mdl-use')) {
      // The use's harness, then its block; a project's step or node pick is no row of the tab: the tab itself.
      if (t.dataset.engine) mvState.jobs.engine = t.dataset.engine;
      location.hash = modelsHash('jobs', USE_JOBS_PART[t.dataset.kind] || '');
    }
    else if (t.classList.contains('mdl-act-more')) {
      openMenu({ doc: document, anchor: t, align: 'end', label: 'More', items: [
        { label: panel.actions.delLabel, danger: true, onSelect: () => { void deleteModelFlow(id); } },
      ] });
    } else if (t.classList.contains('mdl-act')) {
      const act = t.dataset.act;
      if (act === 'test') void testModelFlow(id);
      else if (act === 'edit') {
        mvState.editing = (mvState.data?.models || []).find((m) => m.id === id) || null;
        mvState.prefill = null;
        openModelEditorDialog();
      } else if (act === 'duplicate') void duplicateModelFlow(id);
      else if (act === 'copy') void editPluginCopyFlow(panel.plugin, id);
      else if (act === 'promote') void promoteModelFlow(id);
    }
  }

  /** The Catalogue's own clicks: its toolbar, rows and fixes (Share as plugin is a screen of the model dialog). */
  function onModelsClick(ev) {
    const t = ev.target.closest('button');
    if (t) onModelsToolbarClick(t);
  }
  // The Models tab the address names ('catalogue' | 'jobs' | 'providers'), or '' off the Models page.
  function currentModelsTab() {
    return currentView() === 'models' ? parseModelsParam(parseHash()[1]).tab : '';
  }
  // Show one Models tab: its panel, its lit tab, the head actions that belong to it; then the place `rest` names on it
  // (a catalogue row, a Jobs block, a provider row). The Catalogue and Providers draw from what is loaded; a Jobs show
  // reads that tab (settings, /api/config and the readiness preflight), then reveals its block. True: the row is revealed.
  function showModelsTab(tab, rest) {
    const section = views.find((v) => v.dataset.view === 'models');
    if (!section) return false;
    for (const panel of section.querySelectorAll('.mdl-panel[data-tab]')) panel.hidden = panel.dataset.tab !== tab;
    paintModelsTabs(modelsTabsNav, { active: tab, count: mvState.count ?? null });
    for (const n of section.querySelectorAll('[data-tab-only]')) n.hidden = n.dataset.tabOnly !== tab;
    // The info-tip bubble lives on <body>: a tip opened on one tab must not float over the next.
    if (tab !== modelsTabShown) hideInfoTip();
    modelsTabShown = tab;
    // Leaving the Catalogue closes the side panel: nothing else redraws its host, so it would show again on return.
    if (tab !== 'catalogue' && (mvState.cat.open || el.modelPanelHost?.childElementCount)) closeModelPanel();
    if (tab === 'catalogue') {
      const id = modelParamId(rest);
      // A hop to a row inside the open page draws from the loaded catalogue (the narrowing that could hide it cleared).
      return !!id && openModelFromAddress(id, rest);
    } else if (tab === 'jobs') {
      // '<part>/<harness>' names the harness that owns what a link means (Settings' Run naming is Claude's helper job, its
      // Memory defragment the run engine's): show it first, as "Used by" does, else the default harness's card opens.
      const [part, owner = ''] = rest.split('/');
      if (MODEL_ENGINE_NAMES.includes(owner)) mvState.jobs.engine = owner;
      // The block only while the address still names it and nobody works elsewhere: the read can land after the user moved on.
      const away = wentOn(document);
      void loadJobs().then(() => { if (!away() && rest && currentModelsTab() === 'jobs' && parseModelsParam(parseHash()[1]).rest === rest) revealJobsPart(part); });
    } else if (tab === 'providers') {
      paintProvidersTab();
      return revealProviderRow(rest);
    }
    return false;
  }
  /** The page is on screen (or asked for again): the tab of the address, and on an entry a fresh read. */
  function showModelsPage(param, prevView) {
    // Three tabs, the first part of the param (parseModelsParam): Catalogue, Jobs, Providers. Entering the page (or
    // a hop before the catalogue ever loaded) reads the catalogue, the providers and GET /api/settings (the
    // Catalogue's Default chip, the load error on the Jobs line). A switch to Catalogue or Providers only shows
    // another panel, so what was typed stays; each Jobs show reads that tab (showModelsTab).
    const { tab, rest } = parseModelsParam(param);
    const entry = prevView !== 'models' || !mvState.data;
    if (prevView !== 'models') {
      providersTab.providersDrawnKey = '';   // each entry draws the Providers tab once
      // No hook runs on leaving the page: an entry starts with the side panel closed, unless the address names a model
      // (showModelsTab opens it just below).
      if (!(tab === 'catalogue' && modelParamId(rest))) {
        mvState.cat.open = null;
        el.modelPanelHost?.replaceChildren();
      }
    }
    const revealed = showModelsTab(tab, rest);
    if (entry) {
      const modelId = tab === 'catalogue' ? modelParamId(rest) : '';
      const harness = modelId && harnessOf(modelId);
      const foldAtLink = mvState.cat.fold;
      const away = wentOn(document);
      // The reveals below use the tab and rest of THIS route; revealModelCard and revealProviderRow check the live
      // address themselves, so a load that lands after the user moved on flashes nothing. A Jobs block's reveal
      // follows the tab's own read (showModelsTab).
      void loadSettings();
      // Runs on the newest read: this entry's, or a window focus' or a refresh's that overtook it. A later entry
      // paints and reveals instead.
      const entrySeq = ++modelsEntrySeq;
      void loadModelsView().then(() => {
        const elsewhere = away();
        if (entrySeq !== modelsEntrySeq) return;
        paintProvidersTab();
        // A row that was there before the read is held through it (markFound); a second reveal would take the page back from
        // a person who went on from there. Only a model that the read brought to another harness has its row elsewhere now,
        // and only a Catalogue still as the link left it follows it there: nothing narrowed or folded, no other model open,
        // and no focus on another control (the linked row had it, and was drawn away).
        const { open, query, filter, source, fold } = mvState.cat;
        const asLinked = open === modelId && !query && filter === 'all' && source === 'any' && fold === foldAtLink
          && document.activeElement === document.body;
        if (revealed && !(asLinked && harnessOf(modelId) !== harness)) return;
        // A reload or a search pick from another page on '#models/model/<id>' opens the panel once the catalogue is here
        // (only while the address still names it). A person who works elsewhere by now keeps the page, their focus and
        // what they narrowed: the model opens beside it, unless they opened another one.
        if (modelId && currentModelsTab() === 'catalogue' && parseHash()[1] === rest) {
          if (!elsewhere) openModelFromAddress(modelId, rest);
          else if (!mvState.cat.open) { mvState.cat.open = modelId; renderModelsViewBody(); }
        }
        if (tab === 'providers' && !elsewhere) revealProviderRow(rest);
      });
    }
  }
  // The catalogue's own narrowing can hide the row a pick names (or "Show all"): clear its search, chip, Source and
  // just-imported filter.
  function showAllModels() {
    mvState.cat.query = '';
    mvState.cat.filter = 'all';
    mvState.cat.source = 'any';
    mvState.justImported = null;
  }
  /** The first harness group that holds the model, however the list is narrowed; undefined when none does. Built-ins carry no
   *  `engine`, so it comes from the view model, not the model. */
  function harnessOf(id) {
    const lc = id.toLowerCase();
    return buildCatalogue({ ...catalogueData(), justImported: null }, {}).groups
      .find((g) => g.subs.some((s) => s.rows.some((r) => String(r.id).toLowerCase() === lc)))?.engine;
  }
  // '#models/model/<id>' (a built-in too): every narrowing cleared, the first harness group holding the id unfolded, its
  // side panel open; then the row is scrolled to, focused and highlighted.
  function openModelFromAddress(id, param) {
    showAllModels();
    const harness = harnessOf(id);
    if (harness) mvState.cat.fold = { ...mvState.cat.fold, [harness]: false };
    mvState.cat.open = id;
    if (mvState.data) renderModelsViewBody();
    return revealModelCard(id, param);
  }
  // Still on that address once the catalogue painted: scroll to the row, focus it (the row is the button), highlight it.
  // True: the row is there.
  function revealModelCard(id, param) {
    if (currentView() !== 'models' || parseHash()[1] !== param || !el.modelsList || !modelRowEl(id)) return false;
    markFound(() => modelRowEl(id), { field: (r) => r });
    return true;
  }
  // '#models/providers/<copilot|openrouter|openai|anthropic|speech|images|sound>': the provider's row unfolded (never
  // folded) and highlighted, with its sign-in or key field focused, else its first field, else its first button. Only
  // while the address still names that row: a stale reveal unfolds and marks nothing. True: the row is there.
  function revealProviderRow(param) {
    if (!param || currentModelsTab() !== 'providers' || parseModelsParam(parseHash()[1]).rest !== param || !el.providersList) return false;
    const row = () => [...el.providersList.querySelectorAll('.mv-pv-row[data-provider]')].find((n) => n.dataset.provider === param);
    if (!row()) return false;
    mvState.pvOpen[param] = true;
    toggleProviderRow(el.providersList, param, true);
    markFound(() => row()?.closest('.mv-pv-card') || row(), { field: () => providerRevealTarget(row()) });
    return true;
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    document.getElementById('models-tabs-host')?.replaceChildren(modelsTabsNav);

    jobsTab.wire();

    providersTab.wire();

    el.modelsList?.addEventListener('input', onModelsToolbar);
    el.modelPanelHost?.addEventListener('click', onModelPanelClick);
    // Escape closes the Catalogue's side panel, last: an open menu stops its own Escape first (this is the bubble
    // phase).
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || pageEscapeYields(e)) return;
      if (currentModelsTab() !== 'catalogue' || !mvState.cat.open || !el.modelPanelHost?.querySelector('.mdl-side')) return;
      if (document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;   // an open menu or picker closes first
      // Escape typed in a text field (the search) is the field's: the browser clears it (a switch or a button is no field).
      if (e.target?.matches?.('input:not([type=checkbox]):not([type=radio]), textarea, select')) return;
      e.preventDefault();
      closeModelPanel({ focusRow: true });
    }, { signal: life.signal });
    el.modelsList?.addEventListener('change', onModelsListChange);
    el.modelsList?.addEventListener('click', onModelsClick);

    modelDialog.wire();

    if (el.modelCreateBtn) el.modelCreateBtn.addEventListener('click', () => openAddModelDialog());
    // More: the page's rarer actions in a menu (today Share as plugin, which opens in the model dialog).
    if (el.modelsMoreBtn) {
      el.modelsMoreBtn.addEventListener('click', () => {
        openMenu({ doc: document, anchor: el.modelsMoreBtn, align: 'end', label: 'More', items: [
          { label: 'Share as plugin', onSelect: () => openShareDialog() },
        ] });
      });
    }
  }

  /** Stop what outlives the page: the listeners on the document and the timers of its tabs. */
  function destroy() {
    life.abort();
    jobsTab.destroy();
    providersTab.destroy();
  }

  return {
    loadJobs, repaintJobs, paintProvidersTab, repaintProviders, providerRoot, mvState, syncRunEngine, loadModelsView,
    wire, load: loadModelsView, paint: renderModelsViewBody, show: showModelsPage, destroy,
  };
}
