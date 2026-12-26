// ui/public/models/jobs-controller.mjs — the Models page's Jobs tab: which model does each of Worca's own jobs, one harness at a time,
// as a draft until Save.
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

// ---- Models › Jobs: which model does which job. jobs-model.mjs builds the view model from the last
// reads and the draft, jobs-view.mjs draws it into #jobs-root, model-picker.mjs is every pick's menu. One draft holds
// the edits of every harness; Save sends what differs in one POST /api/settings.

/** One GET of the tab: its JSON object ({} when the body is no object), or null when the read failed or threw. */
async function jobsRead(url) {
  const { ok, data } = await jsonResult('GET', url);
  if (!ok) return null;
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

/** A role tile's or a job row's view model by setting id, else null. */
const jobsRow = (vm, id) => vm.roles.find((r) => r.id === id) || vm.sections.flatMap((s) => s.rows).find((r) => r.id === id) || null;

// The tab's controls a draw makes anew: a repaint hands the keyboard back to the same one, told apart by its row's
// setting id, its card and its harness.
const JOBS_FOCUS_CLASSES = ['mdl-hx-t', 'mdl-default-btn', 'mdl-tile', 'mdl-pick', 'mdl-job-test', 'mdl-job-clear', 'mdl-override', 'mdl-show-all', 'mdl-discard', 'mdl-save'];
const jobsFocusSig = (n) => JSON.stringify([n.closest('[data-setting]')?.dataset.setting || '', n.closest('[data-section]')?.dataset.section || '', n.dataset.engine || '']);
/** The focused control of the tab as { cls, sig }, or null when the focus is elsewhere. */
function jobsFocus(root) {
  const a = document.activeElement;
  if (!a || !a.classList || !root.contains(a)) return null;
  const cls = JOBS_FOCUS_CLASSES.find((c) => a.classList.contains(c));
  return cls ? { cls, sig: jobsFocusSig(a) } : null;
}
/** Focus the new twin of `f`; a row's clear or Test that is gone hands it to the row's picker. */
function restoreJobsFocus(root, f) {
  if (!f) return;
  const twin = (cls) => [...root.querySelectorAll(`.${cls}`)].find((n) => jobsFocusSig(n) === f.sig);
  const next = twin(f.cls) || twin('mdl-pick');
  if (!next || document.activeElement === next) return;
  try { next.focus({ preventScroll: true }); } catch { /* detached */ }
}

export function createJobsController({ host: el, deps }) {
  const { syncRunEngine, addEngineLocks, currentModelsTab, testModelRow, setDefaultRunEngine } = deps;

  // The number of the newest Jobs tab read (loadJobs): an older read writes no settings and draws nothing.
  let jobsLoadSeq = 0;
  let jobsNewest = { seq: 0, done: null };     // the newest load, for the callers it overtook
  // The 3 s clears of the Jobs blocks an address flashed, by block id: a repaint draws a new block with the same id.
  const jobsFoundTimers = new Map();
  const life = new window.AbortController();   // ends with destroy()

  /** Reads the Jobs tab: GET /api/settings and /api/config (no project) and, with `engines`, GET /api/engines (the
   *  readiness preflight: on a show only, never from a broadcast), together. The newest call wins: an older one writes
   *  no settings and draws nothing. A failed settings or config read draws nothing new and leaves `loaded` as it was; a
   *  body without steps, models or engines reads as empty. The draft is kept: what is saved changes underneath it.
   *  Never rejects, and never writes #models-jobs-msg (loadSettings' load error lives there). A call a newer one
   *  overtook ends with that one: only then is the tab drawn, and a caller goes on to reveal a block of it. */
  function loadJobs(opts) {
    const done = readJobsTab(opts);
    jobsNewest = { seq: jobsLoadSeq, done };
    return done;
  }
  async function readJobsTab({ engines = true } = {}) {
    const seq = ++jobsLoadSeq;
    const j = deps.mvState.jobs;
    const [settings, cfg, eng] = await Promise.all([jobsRead('/api/settings'), jobsRead('/api/config'), engines ? jobsRead('/api/engines') : null]);
    // The readiness rows and the broker's locks are kept from whichever read brought them; a body without the list
    // keeps both (the locks the boot learned from /api/engine-locks too).
    const rows = Array.isArray(eng?.engines) ? eng.engines : null;
    if (rows) {
      j.engines = rows;
      setEngineLocks(rows); applyEngineLocks();
    }
    if (seq !== jobsLoadSeq) {
      if (rows) repaintJobs();
      // Why: After a save the newest load is still this one: waiting for its own promise never ends.
      if (jobsNewest.seq > seq) await jobsNewest.done;   // a save counts up too, with no read to wait for
      return;
    }
    if (!settings || !cfg) return;
    j.settings = settings;
    j.config = {
      catalog: Array.isArray(cfg.models) ? cfg.models : [],
      steps: Array.isArray(cfg.steps) ? cfg.steps.filter((s) => s && typeof s.key === 'string').map((s) => ({ key: s.key, label: s.label })) : [],
    };
    // The first read opens the tab on the default harness, unless a "Used by" press already named one.
    if (j.engine === null) j.engine = (typeof settings.runEngine === 'string' && settings.runEngine) || 'claude';
    syncRunEngine(settings);
    j.loaded = true;
    renderJobsTab();
  }

  /** What buildJobs reads: the last reads, the broker's locks, the flags and the ids GET /api/models marks testable. */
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

  /** The view model and its data. Below Expert the tab shows the default harness; a locked one gives way to Claude Code
   *  (the harness tiles press the first unlocked tile). */
  function jobsModel() {
    const j = deps.mvState.jobs;
    const data = jobsData();
    const def = (typeof data.settings.runEngine === 'string' && data.settings.runEngine) || 'claude';
    const want = levelAtLeast('expert') ? (j.engine || def) : def;
    const engine = data.locks.some((l) => l.name === want) ? 'claude' : want;
    return { data, vm: buildJobs(data, j.draft, { engine, showAll: j.showAll, revealed: j.revealed }) };
  }

  /** Draws the tab into #jobs-root from the last reads and the draft. Keeps the scroll, the focused control and the
   *  flash of the block an address opened (the new block takes it over by id). While a Save is out the Save it draws is
   *  busy ("Saving…", off), as withButton draws it. Fetches nothing. */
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

  /** Redraws the tab while it shows (a flag, the interface level). Fetches nothing; off the tab it does nothing. */
  function repaintJobs() {
    if (deps.mvState.jobs.loaded && currentModelsTab() === 'jobs') renderJobsTab();
  }
  /** Scrolls to and flashes (markFound) the block `rest` names (the part of a '<part>/<harness>' address), its first
   *  enabled button focused. An unknown word or a block that is not drawn (Design with its flag off) reveals nothing;
   *  the address stays as typed. The flash ends after 3 s on whichever block holds its id then, as a repaint draws a new one. */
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

  /** Opens the picker of a role tile or a job row with that row's value and rules; a pick goes into the draft. */
  function openJobPicker(anchor) {
    const id = anchor.closest('[data-setting]')?.dataset.setting || '';
    const { data, vm } = jobsModel();
    const row = jobsRow(vm, id);
    if (!row) return;
    openModelPicker({ doc: document, win: window, anchor, catalog: data.catalog, engine: vm.engine, value: row.value, clearLabel: row.clearLabel,
      decideLabel: row.decideLabel || '', modelOnly: !!row.modelOnly, allowEffortOnly: !!row.allowEffortOnly,
      onPick: (value) => { deps.mvState.jobs.draft[id] = value; renderJobsTab(); } });
  }

  /** "Override a step" / "Override a helper job": a pick shows that row (nothing is stored until its own pick) and
   *  opens its picker. */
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

  /** Save: what differs from what is saved, in one POST /api/settings; its answer is what is saved now. A refusal keeps
   *  the draft and says why on the Jobs line. The tab can repaint while the POST is out (a pick, the save's own
   *  settings-changed): Save stays busy and a press on it sends nothing; a pick made meanwhile stays in the draft, as only
   *  the ids still holding the value sent leave it, and only the rows revealed before the save fold again. */
  async function saveJobs(btn) {
    const j = deps.mvState.jobs;
    if (j.saving) return;
    const body = jobsSaveBody(j.draft, jobsSaved(j.settings || {}));
    if (!Object.keys(body).length) return;   // an empty body would mean "nothing"; the bar shows only with changes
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
    // A refusal redraws too: a Save drawn while the POST was out is busy until then.
    if (!r.ok) { reportStatus(el.modelsJobsMsg, 'form-msg', r.error, 'err-inline'); renderJobsTab(); return; }
    if (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) {
      ++jobsLoadSeq;   // a read sent before this answer is older than it: it draws nothing
      j.settings = r.data;
    }
    const changed = new Set(jobsDirty(j.draft, sent));
    for (const id of Object.keys(sent)) if (Object.hasOwn(j.draft, id) && !changed.has(id)) delete j.draft[id];
    for (const id of shown) if (!Object.hasOwn(j.draft, id)) j.revealed.delete(id);
    syncRunEngine(j.settings);
    reportStatus(el.modelsJobsMsg, 'form-msg', 'Saved.', 'ok');
    renderJobsTab();
  }

  /** The tab's clicks (one delegate on #jobs-root): the harness tiles, Default for new runs, the role tiles and row
   *  pickers, a row's Test and clear, Override, Show all, and the save bar. */
  async function onJobsClick(ev) {
    const t = ev.target.closest('button');
    const root = el.jobsRoot;
    if (!t || !root || !root.contains(t) || t.disabled) return;
    const j = deps.mvState.jobs;
    const is = (c) => t.classList.contains(c);
    const id = t.closest('[data-setting]')?.dataset.setting || '';
    const section = t.closest('[data-section]')?.dataset.section || '';
    if (is('mdl-hx-t')) {
      // The tile's own listener already moved aria-pressed; the draft stays.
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
      // A refused Save's line goes with the draft it was about (loadSettings' load error stays).
      if (!el.modelsJobsMsg?.textContent.startsWith('Could not load settings: ')) reportStatus(el.modelsJobsMsg, 'form-msg', '');
      renderJobsTab();
    }
    else if (is('mdl-save')) await saveJobs(t);
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    document.addEventListener('worca:level', () => repaintJobs(), { signal: life.signal });
    // The requirements flag flips: GET /api/settings carries the interview's stored pair and its default only while it
    // is on, so the tab reads again.
    const offs = [onFlagChange('requirements', () => { if (deps.mvState.jobs.loaded) void loadJobs({ engines: false }); }),
      // The design flag flips: the Design card comes or goes.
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
