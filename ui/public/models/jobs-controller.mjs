import { jsonResult, refusalText } from '../http.mjs';
import { withButton } from '../feedback.mjs';
import { applyEngineLocks, setEngineLocks } from '../engine-locks.mjs';
import { buildJobs, jobsDirty, jobsSaveBody, jobsSaved } from './jobs-model.mjs';
import { openOverrideMenu, renderJobs } from './jobs-view.mjs';
import { openModelPicker } from './model-picker.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { flagOn, onFlagChange } from '../flags.mjs';
import { reportStatus } from '../page-util.mjs';
import { markFound } from '../shell/jump-to.mjs';

async function jobsRead(url) {
  const { ok, data } = await jsonResult('GET', url);
  if (!ok) return null;
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

const jobsRow = (vm, id) => vm.roles.find((r) => r.id === id) || vm.sections.flatMap((s) => s.rows).find((r) => r.id === id) || null;

const JOBS_FOCUS_CLASSES = ['mdl-hx-t', 'mdl-default-btn', 'mdl-tile', 'mdl-pick', 'mdl-job-test', 'mdl-job-clear', 'mdl-override', 'mdl-show-all', 'mdl-discard', 'mdl-save'];
const jobsFocusSig = (n) => JSON.stringify([n.closest('[data-setting]')?.dataset.setting || '', n.closest('[data-section]')?.dataset.section || '', n.dataset.engine || '']);
function jobsFocus(root) {
  const a = document.activeElement;
  if (!a || !a.classList || !root.contains(a)) return null;
  const cls = JOBS_FOCUS_CLASSES.find((c) => a.classList.contains(c));
  return cls ? { cls, sig: jobsFocusSig(a) } : null;
}
function restoreJobsFocus(root, f) {
  if (!f) return;
  const twin = (cls) => [...root.querySelectorAll(`.${cls}`)].find((n) => jobsFocusSig(n) === f.sig);
  const next = twin(f.cls) || twin('mdl-pick');
  if (!next || document.activeElement === next) return;
  try { next.focus({ preventScroll: true }); } catch {}
}

export function createJobsController({ host: el, deps }) {
  const { syncRunEngine, addEngineLocks, currentModelsTab, testModelRow, setDefaultRunEngine } = deps;

  let jobsLoadSeq = 0;
  let jobsNewest = { seq: 0, done: null };
  const jobsFoundTimers = new Map();
  const life = new window.AbortController();

  function loadJobs(opts) {
    const done = readJobsTab(opts);
    jobsNewest = { seq: jobsLoadSeq, done };
    return done;
  }
  async function readJobsTab({ engines = true } = {}) {
    const seq = ++jobsLoadSeq;
    const j = deps.mvState.jobs;
    const [settings, cfg, eng] = await Promise.all([jobsRead('/api/settings'), jobsRead('/api/config'), engines ? jobsRead('/api/engines') : null]);
    const rows = Array.isArray(eng?.engines) ? eng.engines : null;
    if (rows) {
      j.engines = rows;
      setEngineLocks(rows); applyEngineLocks();
    }
    if (seq !== jobsLoadSeq) {
      if (rows) repaintJobs();
      // Why: After a save the newest load is still this one: waiting for its own promise never ends.
      if (jobsNewest.seq > seq) await jobsNewest.done;
      return;
    }
    if (!settings || !cfg) return;
    j.settings = settings;
    j.config = {
      catalog: Array.isArray(cfg.models) ? cfg.models : [],
      steps: Array.isArray(cfg.steps) ? cfg.steps.filter((s) => s && typeof s.key === 'string').map((s) => ({ key: s.key, label: s.label })) : [],
    };
    if (j.engine === null) j.engine = (typeof settings.runEngine === 'string' && settings.runEngine) || 'claude';
    syncRunEngine(settings);
    j.loaded = true;
    renderJobsTab();
  }

  function jobsData() {
    const j = deps.mvState.jobs;
    const d = deps.mvState.data || {};
    const testable = new Set();
    for (const key of ['predefined', 'codex', 'copilot', 'models', 'plugin', 'policy']) {
      for (const m of Array.isArray(d[key]) ? d[key] : []) if (m && m.testable === true && typeof m.id === 'string') testable.add(m.id);
    }
    return {
      settings: j.settings || {}, steps: j.config?.steps || [], catalog: j.config?.catalog || [], engines: j.engines, locks: addEngineLocks(),
      flags: { requirements: flagOn('requirements'), design: flagOn('design'), smartRunNaming: flagOn('smartRunNaming'), commandSummaries: flagOn('commandSummaries') },
      testable,
    };
  }

  function jobsModel() {
    const j = deps.mvState.jobs;
    const data = jobsData();
    const def = (typeof data.settings.runEngine === 'string' && data.settings.runEngine) || 'claude';
    const want = levelAtLeast('expert') ? (j.engine || def) : def;
    const engine = data.locks.some((l) => l.name === want) ? 'claude' : want;
    return { data, vm: buildJobs(data, j.draft, { engine, showAll: j.showAll, revealed: j.revealed }) };
  }

  function renderJobsTab() {
    const root = el.jobsRoot;
    if (!root) return;
    const { data, vm } = jobsModel();
    const focus = jobsFocus(root);
    const found = new Set([...root.querySelectorAll('.is-found[id]')].map((n) => n.id));
    const scrolled = [];
    for (let n = root.parentElement; n; n = n.parentElement) if (n.scrollTop) scrolled.push([n, n.scrollTop]);
    root.replaceChildren(renderJobs(vm, { doc: document, engines: data.engines, locks: data.locks }));
    const save = deps.mvState.jobs.saving ? root.querySelector('.mdl-save') : null;
    if (save) {
      const spin = document.createElement('span');
      spin.className = 'btn-spin';
      spin.setAttribute('aria-hidden', 'true');
      save.replaceChildren(spin, document.createTextNode('Saving…'));
      save.classList.add('is-busy');
      save.setAttribute('aria-busy', 'true');
      save.disabled = true;
    }
    for (const n of root.querySelectorAll('[id]')) if (found.has(n.id)) n.classList.add('is-found');
    restoreJobsFocus(root, focus);
    for (const [n, top] of scrolled) n.scrollTop = top;
  }

  function repaintJobs() {
    if (deps.mvState.jobs.loaded && currentModelsTab() === 'jobs') renderJobsTab();
  }
  function revealJobsPart(rest) {
    const part = Object.hasOwn(deps.JOBS_PART_OF, rest) ? deps.JOBS_PART_OF[rest] : '';
    const block = part ? document.getElementById(`jobs-${part}`) : null;
    if (!block || !el.jobsRoot?.contains(block)) return;
    markFound(() => document.getElementById(block.id), { field: (b) => [...b.querySelectorAll('button')].find((x) => !x.disabled) });
    const id = block.id;
    clearTimeout(jobsFoundTimers.get(id));
    jobsFoundTimers.set(id, setTimeout(() => {
      jobsFoundTimers.delete(id);
      for (const n of el.jobsRoot?.querySelectorAll('.is-found[id]') || []) if (n.id === id) n.classList.remove('is-found');
    }, 3000));
  }

  function openJobPicker(anchor) {
    const id = anchor.closest('[data-setting]')?.dataset.setting || '';
    const { data, vm } = jobsModel();
    const row = jobsRow(vm, id);
    if (!row) return;
    openModelPicker({ doc: document, win: window, anchor, catalog: data.catalog, engine: vm.engine, value: row.value, clearLabel: row.clearLabel,
      decideLabel: row.decideLabel || '', modelOnly: !!row.modelOnly, allowEffortOnly: !!row.allowEffortOnly,
      onPick: (value) => { deps.mvState.jobs.draft[id] = value; renderJobsTab(); } });
  }

  function openJobsOverride(anchor) {
    const key = anchor.closest('[data-section]')?.dataset.section || '';
    const section = jobsModel().vm.sections.find((s) => s.key === key);
    if (!section) return;
    openOverrideMenu({ doc: document, win: window, anchor, section, onPick: (id) => {
      deps.mvState.jobs.revealed.add(id);
      renderJobsTab();
      const pick = [...(el.jobsRoot?.querySelectorAll('.mdl-job-row') || [])].find((r) => r.dataset.setting === id)?.querySelector('.mdl-pick');
      if (pick) openJobPicker(pick);
    } });
  }

  async function saveJobs(btn) {
    const j = deps.mvState.jobs;
    if (j.saving) return;
    const body = jobsSaveBody(j.draft, jobsSaved(j.settings || {}));
    if (!Object.keys(body).length) return;
    const sent = { ...j.draft };
    const shown = new Set(j.revealed);
    j.saving = true;
    let r;
    try {
      r = await withButton(btn, async () => {
        const { ok, status, data } = await jsonResult('POST', '/api/settings', body);
        return ok ? { ok: true, data } : { ok: false, error: refusalText(status, data) };
      }, { busy: 'Saving…', done: 'Saved' });
    } finally { j.saving = false; }
    if (r.skipped) return;
    if (!r.ok) { reportStatus(el.modelsJobsMsg, 'form-msg', r.error, 'err-inline'); renderJobsTab(); return; }
    if (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) {
      ++jobsLoadSeq;
      j.settings = r.data;
    }
    const changed = new Set(jobsDirty(j.draft, sent));
    for (const id of Object.keys(sent)) if (Object.hasOwn(j.draft, id) && !changed.has(id)) delete j.draft[id];
    for (const id of shown) if (!Object.hasOwn(j.draft, id)) j.revealed.delete(id);
    syncRunEngine(j.settings);
    reportStatus(el.modelsJobsMsg, 'form-msg', 'Saved.', 'ok');
    renderJobsTab();
  }

  async function onJobsClick(ev) {
    const t = ev.target.closest('button');
    const root = el.jobsRoot;
    if (!t || !root || !root.contains(t) || t.disabled) return;
    const j = deps.mvState.jobs;
    const is = (c) => t.classList.contains(c);
    const id = t.closest('[data-setting]')?.dataset.setting || '';
    const section = t.closest('[data-section]')?.dataset.section || '';
    if (is('mdl-hx-t')) {
      if (t.dataset.engine) { j.engine = t.dataset.engine; renderJobsTab(); }
    } else if (is('mdl-default-btn')) {
      const engine = jobsModel().vm.engine;
      if (await setDefaultRunEngine(engine) === true) { j.settings = { ...(j.settings || {}), runEngine: engine }; renderJobsTab(); }
    } else if (is('mdl-tile') || is('mdl-pick')) openJobPicker(t);
    else if (is('mdl-job-clear')) { if (id) { j.draft[id] = null; renderJobsTab(); } }
    else if (is('mdl-override')) openJobsOverride(t);
    else if (is('mdl-show-all')) { if (section) { j.showAll[section] = !j.showAll[section]; renderJobsTab(); } }
    else if (is('mdl-job-test')) { const model = jobsRow(jobsModel().vm, id)?.value?.model; if (model) void testModelRow(model, t); }
    else if (is('mdl-discard')) {
      j.draft = {};
      j.revealed.clear();
      if (!el.modelsJobsMsg?.textContent.startsWith('Could not load settings: ')) reportStatus(el.modelsJobsMsg, 'form-msg', '');
      renderJobsTab();
    }
    else if (is('mdl-save')) await saveJobs(t);
  }

  function wire() {
    document.addEventListener('worca:level', () => repaintJobs(), { signal: life.signal });
    const offs = [onFlagChange('requirements', () => { if (deps.mvState.jobs.loaded) void loadJobs({ engines: false }); }),
      onFlagChange('design', () => repaintJobs())];
    life.signal.addEventListener('abort', () => { for (const off of offs) off(); });
    el.jobsRoot?.addEventListener('click', (ev) => { void onJobsClick(ev); });
  }

  function destroy() {
    life.abort();
    for (const t of jobsFoundTimers.values()) clearTimeout(t);
    jobsFoundTimers.clear();
  }

  return {
    loadJobs, repaintJobs, revealJobsPart, wire, destroy,
  };
}
