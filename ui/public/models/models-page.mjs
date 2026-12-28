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
import { engineSetup } from '../../../src/shared/engine-setup.mjs';
import { deleteRefsSummary } from '../models-view.mjs';
import { openMenu } from '../workflows/menu.mjs';
import { createModelDialog, freshAddList } from './model-dialog.mjs';
import { addEngineLocks, createAddModelFlow } from './add-model-flow.mjs';
import { createJobsController } from './jobs-controller.mjs';
import { createProvidersController } from './providers-controller.mjs';
import { focusTwin } from './focus-twin.mjs';
import { reportStatus } from '../page-util.mjs';
import { markFound, wentOn } from '../shell/jump-to.mjs';

const CAT_FOCUS_CLASSES = ['mv-search', 'mdl-source', 'filter-chip', 'mdl-show-all', 'mdl-grp-toggle', 'mdl-grp-more', 'mdl-row',
  'mdl-fix', 'mv-hide-builtin', 'mdl-side-close', 'mdl-act', 'mdl-act-more', 'mdl-copy-id', 'mdl-use'];
const catFocusKey = (n) => {
  const cls = CAT_FOCUS_CLASSES.find((c) => n.classList.contains(c));
  return cls ? JSON.stringify([cls, n.closest('.mdl-grp[data-engine]')?.dataset.engine || '', n.dataset.id || '',
    n.dataset.filter || '', n.dataset.engine || '', n.dataset.row || '', n.dataset.act || '']) : '';
};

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

function goToProviders(provider) {
  location.hash = modelsHash('providers', provider);
}

const USE_JOBS_PART = Object.freeze({ role: 'roles', step: 'steps', helper: 'helpers', design: 'design' });
function modelParamId(param) {
  if (!param.startsWith('model/') || param.length <= 6) return '';
  try { return decodeURIComponent(param.slice(6)); } catch { return ''; }
}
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
    confirmModal, refreshFreeDaily, testFlow, readyEngines, openEngineSetup, selectedProjectPath, loadConfig, loadRunDefaults,
    pageEscapeYields, hideInfoTip, loadSettings,
  } = deps;
  const life = new window.AbortController();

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
  const modelsTabsNav = renderModelsTabs(document, {});
  let modelsTabShown = '';
  let modelsLoadSeq = 0;
  let modelsLoadNewest = null;
  let modelsEntrySeq = 0;

  const mvState = {
    data: null, editing: null, prefill: null,
    agyVariants: [], providers: null, signIn: null, copilotModels: [], justImported: null, openEditorOnLoad: null, returnAfterAdd: null,
    dlg: null,
    pvOpen: {},
    cat: { ...CATALOGUE_VIEW_DEFAULT, fold: { ...CATALOGUE_VIEW_DEFAULT.fold } }, count: null, runEngine: null,
    tests: new Map(),
    jobs: { engine: null, draft: {}, showAll: { steps: false, helpers: false }, revealed: new Set(), settings: null, config: null, engines: null, loaded: false, saving: false },
  };

  function setModelsMsg(text, kind) {
    reportStatus(el.modelsMsg, 'form-msg', text, kind);
  }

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
      engines: ready === null ? null : MODEL_ENGINE_NAMES.map((name) => (deps.engineReadyRows || []).find((r) => r && r.name === name)
        || { name, ready: ready.includes(name) }),
      runEngine: mvState.runEngine,
      engineLocks: MODEL_ENGINE_NAMES.filter((name) => engineLock(name) !== null).map((name) => ({ name, reason: 'Off while the credential broker is on' })),
      justImported: mvState.justImported ?? null,
    };
  }

  function repaintCatalogue() { renderModelsViewBody(); }

  function renderModelsViewBody() {
    if (!el.modelsList) return;
    const refocus = [el.modelsList, el.modelPanelHost].map((host) => focusTwin(host, catFocusKey));
    const data = catalogueData();
    const vm = buildCatalogue(data, mvState.cat);
    mvState.count = mvState.data ? vm.count : null;
    const { query, filter, source } = mvState.cat;
    el.modelsList.replaceChildren(renderCatalogue(vm, { doc: document, query, filter, source }));
    paintModelPanel(data);
    for (const give of refocus) give();
    paintModelsTabs(modelsTabsNav, { active: modelsTabShown || 'catalogue', count: mvState.count });
  }

  function paintModelPanel(data = catalogueData()) {
    if (!el.modelPanelHost) return;
    const panel = mvState.cat.open ? buildModelPanel(data, mvState.cat.open) : null;
    if (!panel && mvState.data) mvState.cat.open = null;
    const node = panel ? renderModelPanel(panel, { doc: document }) : null;
    const shown = panel ? String(panel.id).toLowerCase() : '';
    for (const [lc, t] of mvState.tests) { if (!t.busy && lc !== shown) mvState.tests.delete(lc); }
    if (node) el.modelPanelHost.replaceChildren(node);
    else el.modelPanelHost.replaceChildren();
    if (node) paintModelTest(shown);
  }

  const heldTestButtons = new WeakSet();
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

  function modelRowEl(id, engine = '') {
    if (!el.modelsList || !id) return null;
    const lc = String(id).toLowerCase();
    const rows = [...el.modelsList.querySelectorAll('.mdl-grp[data-engine] .mdl-row[data-id]')].filter((n) => n.dataset.id.toLowerCase() === lc);
    return rows.find((n) => !engine || n.closest('.mdl-grp')?.dataset.engine === engine) || rows[0] || null;
  }

  function syncRunEngine(data) {
    const runEngine = (data && data.runEngine) || null;
    if (runEngine !== mvState.runEngine) {
      mvState.runEngine = runEngine;
      if (mvState.data) renderModelsViewBody();
    }
  }

  function loadModelsView() {
    const seq = ++modelsLoadSeq;
    return (modelsLoadNewest = readModelsView(seq));
  }

  async function readModelsView(seq) {
    if (!el.modelsList) return false;
    setModelsMsg('');
    try {
      const pp = selectedProjectPath();
      const [res, pres, agy] = await Promise.all([
        jsonResult('GET', pp ? `/api/models?projectDir=${encodeURIComponent(pp)}` : '/api/models'), jsonResult('GET', '/api/providers'),
        jsonResult('GET', '/api/models/agy-variants'), loadCredentials(),
      ]);
      if (!res.status || !pres.status) throw new Error(refusalText(0, null, 'GET'));
      if (seq !== modelsLoadSeq) return modelsLoadNewest.then(() => false);
      mvState.providers = pres.ok ? pres.data : null;
      if (!pres.ok) setProvidersMsg(refusalText(pres.status, pres.data), 'err-inline');
      else setProvidersMsg('');
      if (!res.ok) { setModelsMsg(refusalText(res.status, res.data), 'err-inline'); return true; }
      mvState.data = res.data;
      mvState.agyVariants = agy.ok && Array.isArray(agy.data.groups) ? agy.data.groups : [];
      renderModelsViewBody();
      if (mvState.jobs.loaded && currentModelsTab() === 'jobs') void loadJobs({ engines: false });
      if (mvState.openEditorOnLoad) { const add = mvState.openEditorOnLoad; mvState.openEditorOnLoad = null; openAddModelDialog(add); }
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

  async function refreshModelsEverywhere() {
    const newest = await loadModelsView();
    if (currentModelsTab() === 'providers') { if (newest) renderProvidersViewBody(); else paintProvidersTab(); }
    if (mvState.jobs.loaded) void loadJobs({ engines: false });
    try { await loadConfig(selectedProjectPath() || ''); } catch {}
  }

  async function deleteModelFlow(id) {
    const read = await jsonResult('GET', `/api/models/${encodeURIComponent(id)}/refs`);
    const refs = read.ok ? read.data : null;
    const ok = await confirmModal({
      title: refs && refs.predefinedShadow ? 'Remove override' : 'Delete model',
      message: refs ? deleteRefsSummary(id, refs) : `Delete model "${id}"? Jobs that use it will be cleared.`,
      confirmLabel: refs && refs.predefinedShadow ? 'Remove override' : 'Delete',
    });
    if (!ok) return false;
    try {
      const data = await jsonFetch('DELETE', `/api/models/${encodeURIComponent(id)}`);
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

  async function mergeAgyVariantsFlow({ base, name, count, variants, baseExists, uses, efforts, loses }) {
    const jobs = Number(uses);
    const removed = Number(variants);
    const what = baseExists
      ? `Merge ${plural(removed, 'effort variant')} of ${name} into the model "${base}", which then has efforts ${efforts}?`
      : `Merge ${count} ${name} entries into one model "${base}" with efforts ${efforts}?`;
    const them = removed === 1 && baseExists ? 'it' : 'them';
    const kept = jobs === 1 ? `1 job that uses ${them} keeps its effort.` : jobs ? `${jobs} jobs that use ${them} keep their effort.` : '';
    const ok = await confirmModal({ title: 'Merge Antigravity entries', message: [what, kept, loses].filter(Boolean).join(' '), confirmLabel: 'Merge' });
    if (!ok) return;
    try {
      const done = await jsonFetch('POST', '/api/models/agy-merge', { base });
      await loadModelsView();
      setModelsMsg(`Merged into ${done.base}: ${plural(done.removed.length, 'entry', 'entries')} removed, ${plural(done.rewrittenPicks, 'job')} moved.`, '');
    } catch (e) {
      setModelsMsg(e.message, 'err-inline');
    }
  }

  async function testModelFlow(id) {
    const lc = String(id).toLowerCase();
    if (mvState.tests.get(lc)?.busy) return;
    const paint = (text, { busy = false, err = false, done = false } = {}) => {
      const open = mvState.cat.open;
      if (!busy && (typeof open !== 'string' || open.toLowerCase() !== lc)) { mvState.tests.delete(lc); return; }
      mvState.tests.set(lc, { busy, text, err, done });
      paintModelTest(lc);
    };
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
      paint(e.status === 0 ? refusalText(0, null, 'GET') : e.message, { err: true });
    }
  }

  function onModelsListChange(ev) {
    const t = ev.target;
    if (!t || !t.classList) return;
    if (t.classList.contains('mv-hide-builtin')) saveHideBuiltinModels(t);
    else if (t.classList.contains('mdl-source')) {
      mvState.cat.source = t.value || 'any';
      redrawCatalogue((root) => root.querySelector('.mdl-source'));
    }
  }

  function onModelsToolbar(ev) {
    const t = ev.target;
    if (!t || !t.classList) return;
    if (t.classList.contains('mv-search')) {
      mvState.cat.query = t.value;
      renderModelsViewBody();
    }
  }

  function redrawCatalogue(find) {
    renderModelsViewBody();
    const next = el.modelsList && find(el.modelsList);
    try { next?.focus({ preventScroll: true }); } catch {}
  }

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

  function openGroupMenu(anchor, engine) {
    const g = buildCatalogue(catalogueData(), mvState.cat).groups.find((x) => x.engine === engine);
    if (!g) return;
    const items = [{
      label: 'Default for new runs', checked: g.isDefault, disabled: !g.canDefault, hint: g.defaultHint,
      onSelect: () => { void setDefaultRunEngine(engine); },
    }];
    if (engineSetup(engine)) items.push({ label: `Check ${g.name}`, onSelect: () => { openEngineSetup(engine); } });
    openMenu({ doc: document, anchor, align: 'end', label: `More for ${g.name}`, items });
  }

  async function setDefaultRunEngine(engine) {
    try {
      await jsonFetch('POST', '/api/settings', { runEngine: engine });
      mvState.runEngine = engine;
      void loadRunDefaults(state.runTarget === 'workspace' ? '' : (state.projectDir || ''));
      setModelsMsg(`${engineLabel(engine)} is the default for new runs`, 'ok');
      renderModelsViewBody();
      return true;
    } catch (e) {
      setModelsMsg(e.message, 'err');
    }
  }

  function closeModelPanel({ focusRow = false } = {}) {
    const id = mvState.cat.open;
    mvState.cat.open = null;
    el.modelPanelHost?.replaceChildren();
    renderModelsViewBody();
    if (focusRow && id) {
      try { modelRowEl(id)?.focus({ preventScroll: true }); } catch {}
    }
  }

  function onModelPanelClick(ev) {
    const t = ev.target.closest('button');
    if (!t || !el.modelPanelHost.contains(t)) return;
    if (t.classList.contains('mdl-side-close')) { closeModelPanel({ focusRow: true }); return; }
    const panel = mvState.cat.open ? buildModelPanel(catalogueData(), mvState.cat.open) : null;
    if (!panel) return;
    const id = panel.id;
    if (t.classList.contains('mdl-copy-id')) void copyFromButton(t, id);
    else if (t.classList.contains('mdl-use')) {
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

  function onModelsClick(ev) {
    const t = ev.target.closest('button');
    if (t) onModelsToolbarClick(t);
  }
  function currentModelsTab() {
    return currentView() === 'models' ? parseModelsParam(parseHash()[1]).tab : '';
  }
  function showModelsTab(tab, rest) {
    const section = views.find((v) => v.dataset.view === 'models');
    if (!section) return false;
    for (const panel of section.querySelectorAll('.mdl-panel[data-tab]')) panel.hidden = panel.dataset.tab !== tab;
    paintModelsTabs(modelsTabsNav, { active: tab, count: mvState.count ?? null });
    for (const n of section.querySelectorAll('[data-tab-only]')) n.hidden = n.dataset.tabOnly !== tab;
    if (tab !== modelsTabShown) hideInfoTip();
    modelsTabShown = tab;
    if (tab !== 'catalogue' && (mvState.cat.open || el.modelPanelHost?.childElementCount)) closeModelPanel();
    if (tab === 'catalogue') {
      const id = modelParamId(rest);
      return !!id && openModelFromAddress(id, rest);
    } else if (tab === 'jobs') {
      const [part, owner = ''] = rest.split('/');
      if (MODEL_ENGINE_NAMES.includes(owner)) mvState.jobs.engine = owner;
      const away = wentOn(document);
      void loadJobs().then(() => { if (!away() && rest && currentModelsTab() === 'jobs' && parseModelsParam(parseHash()[1]).rest === rest) revealJobsPart(part); });
    } else if (tab === 'providers') {
      paintProvidersTab();
      return revealProviderRow(rest);
    }
    return false;
  }
  function showModelsPage(param, prevView) {
    const { tab, rest } = parseModelsParam(param);
    const entry = prevView !== 'models' || !mvState.data;
    if (prevView !== 'models') {
      providersTab.providersDrawnKey = '';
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
      void loadSettings();
      const entrySeq = ++modelsEntrySeq;
      void loadModelsView().then(() => {
        const elsewhere = away();
        if (entrySeq !== modelsEntrySeq) return;
        paintProvidersTab();
        const { open, query, filter, source, fold } = mvState.cat;
        const asLinked = open === modelId && !query && filter === 'all' && source === 'any' && fold === foldAtLink
          && document.activeElement === document.body;
        if (revealed && !(asLinked && harnessOf(modelId) !== harness)) return;
        if (modelId && currentModelsTab() === 'catalogue' && parseHash()[1] === rest) {
          if (!elsewhere) openModelFromAddress(modelId, rest);
          else if (!mvState.cat.open) { mvState.cat.open = modelId; renderModelsViewBody(); }
        }
        if (tab === 'providers' && !elsewhere) revealProviderRow(rest);
      });
    }
  }
  function showAllModels() {
    mvState.cat.query = '';
    mvState.cat.filter = 'all';
    mvState.cat.source = 'any';
    mvState.justImported = null;
  }
  function harnessOf(id) {
    const lc = id.toLowerCase();
    return buildCatalogue({ ...catalogueData(), justImported: null }, {}).groups
      .find((g) => g.subs.some((s) => s.rows.some((r) => String(r.id).toLowerCase() === lc)))?.engine;
  }
  function openModelFromAddress(id, param) {
    showAllModels();
    const harness = harnessOf(id);
    if (harness) mvState.cat.fold = { ...mvState.cat.fold, [harness]: false };
    mvState.cat.open = id;
    if (mvState.data) renderModelsViewBody();
    return revealModelCard(id, param);
  }
  function revealModelCard(id, param) {
    if (currentView() !== 'models' || parseHash()[1] !== param || !el.modelsList || !modelRowEl(id)) return false;
    markFound(() => modelRowEl(id), { field: (r) => r });
    return true;
  }
  function revealProviderRow(param) {
    if (!param || currentModelsTab() !== 'providers' || parseModelsParam(parseHash()[1]).rest !== param || !el.providersList) return false;
    const row = () => [...el.providersList.querySelectorAll('.mv-pv-row[data-provider]')].find((n) => n.dataset.provider === param);
    if (!row()) return false;
    mvState.pvOpen[param] = true;
    toggleProviderRow(el.providersList, param, true);
    markFound(() => row()?.closest('.mv-pv-card') || row(), { field: () => providerRevealTarget(row()) });
    return true;
  }

  function wire() {
    document.getElementById('models-tabs-host')?.replaceChildren(modelsTabsNav);

    jobsTab.wire();

    providersTab.wire();

    el.modelsList?.addEventListener('input', onModelsToolbar);
    el.modelPanelHost?.addEventListener('click', onModelPanelClick);
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || pageEscapeYields(e)) return;
      if (currentModelsTab() !== 'catalogue' || !mvState.cat.open || !el.modelPanelHost?.querySelector('.mdl-side')) return;
      if (document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;
      if (e.target?.matches?.('input:not([type=checkbox]):not([type=radio]), textarea, select')) return;
      e.preventDefault();
      closeModelPanel({ focusRow: true });
    }, { signal: life.signal });
    el.modelsList?.addEventListener('change', onModelsListChange);
    el.modelsList?.addEventListener('click', onModelsClick);

    modelDialog.wire();

    if (el.modelCreateBtn) el.modelCreateBtn.addEventListener('click', () => openAddModelDialog());
    if (el.modelsMoreBtn) {
      el.modelsMoreBtn.addEventListener('click', () => {
        openMenu({ doc: document, anchor: el.modelsMoreBtn, align: 'end', label: 'More', items: [
          { label: 'Share as plugin', onSelect: () => openShareDialog() },
        ] });
      });
    }
  }

  function destroy() {
    life.abort();
    jobsTab.destroy();
    providersTab.destroy();
  }

  return {
    repaintCatalogue,
    loadJobs, repaintJobs, paintProvidersTab, repaintProviders, providerRoot, mvState, syncRunEngine, loadModelsView,
    wire, load: loadModelsView, paint: renderModelsViewBody, show: showModelsPage, destroy,
  };
}
