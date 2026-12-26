import { jsonResult, refusalText } from '../http.mjs';
import { kindChip, projectKind } from '../run-kind.mjs';
import { scanEngineShown, scanPickToSend } from '../scan-engine-picks.mjs';
import { WORKSPACE_MAX_PROJECTS, workspaceSizeLevel } from '../../../src/shared/workspace-size.mjs';
import { gitOn } from '../git-gate.mjs';
import { NO_ANSWER, postJson, postWithAsks } from '../runs/refusal-retry.mjs';
import { paintScanEffort, paintScanModelPickers, readScanModelPickers, SCAN_PICKER_KEYS, scanModelsFrom, wireScanEngineChange } from './scan-models.mjs';
import { basenameOf, teamMemoryMark } from '../projects/projects-page.mjs';
import { pickedPaths, pickFolder } from '../projects/add-dialogs.mjs';
import { fetchTitleModelCatalog } from '../models/model-lists.mjs';
import { LAST_PROJECT_KEY } from '../projects/folder-browser.mjs';

const WIZ_MODEL_IDS = { engine: 'wiz-scan-engine', scanModel: 'wiz-scan-model', scanEffort: 'wiz-scan-effort', agentModel: 'wiz-agent-model', agentEffort: 'wiz-agent-effort', note: 'wiz-scan-note' };

const WIZ_IMPORT_BADGES = { new: ['blue', 'new'], registered: ['grey', 'already a project'], problem: ['red', "can't join"] };

function importSummary(rows, { capped = 0, listed = 0, truncated = false } = {}) {
  const n = (s) => rows.filter((r) => r.status === s).length;
  const parts = [];
  if (n('new')) parts.push(`${n('new')} new`);
  if (n('registered')) parts.push(`${n('registered')} already a project`);
  if (n('problem')) parts.push(`${n('problem')} that can't join`);
  if (listed) parts.push(`${listed} already in the list`);
  let text = parts.length ? `Found ${parts.join(', ')}.` : 'Found nothing to add.';
  if (capped) text += ` ${capped} left unticked: a workspace holds up to ${WORKSPACE_MAX_PROJECTS} projects.`;
  if (truncated) text += ' The search stopped early: pick a narrower folder.';
  return text;
}

const WIZ_SIZE_NOTES = {
  big: (n) => `A bit big (${n} projects): the scan takes longer and costs more.`,
  'very-big': (n) => `Big workspace (${n} projects): a long, costly scan, and a long description added to every run.`,
  over: (n) => `Too many (${n} selected): a workspace holds up to ${WORKSPACE_MAX_PROJECTS} projects.`,
};

export function createWorkspaceWizard({ host: el, deps }) {
  const {
    state, localStorage, loadProjects, openFolderBrowser, renderProjectOptions, scanEngineAsk, showClaudeSignedOut,
    beginRun,
  } = deps;

  let wizModelCatalog = [];
  let wizModelsPainted = Promise.resolve();
  let wizScanTouched = false;
  let wizScanPickNeeded = true;
  let wizEngineTouched = false;
  let wizScanData = {};

  function resetWizard() {
    state.wizard = { name: '', selectedPaths: [], starting: false, imports: [], importing: false };
  }

  async function enterWizard() {
    resetWizard();
    if (el.wizName) el.wizName.value = '';
    if (el.wizImportPaste) el.wizImportPaste.value = '';
    if (el.wizImportDeep) el.wizImportDeep.checked = false;
    setWizImportHint('');
    setWizImportBusy(false);
    renderWizardImports();
    if (!state.projects.length) await loadProjects();
    renderWizardProjects();
    wizModelsPainted = paintWizardModels();
  }

  function setWizardPicked(path, on) {
    const set = new Set(state.wizard.selectedPaths);
    if (on) set.add(path); else set.delete(path);
    state.wizard.selectedPaths = [...set];
    for (const cb of document.querySelectorAll('#wiz-projects .wiz-proj-cb, #wiz-import-list .wiz-import-cb')) {
      if (cb.value === path && !cb.disabled) cb.checked = on;
    }
    syncWizardStartEnabled();
  }

  function setWizImportHint(text, tone = '') {
    const hint = el.wizImportHint;
    if (!hint) return;
    hint.classList.toggle('err', tone === 'err');
    hint.textContent = text || '';
  }

  function setWizImportBusy(on) {
    for (const b of [el.wizImportAdd, el.wizImportPasteAdd]) if (b) b.disabled = on;
  }

  function assignImportNames() {
    const taken = new Set((Array.isArray(state.projects) ? state.projects : []).map((p) => String((p && p.name) || '').toLowerCase()));
    for (const r of state.wizard.imports) {
      if (r.status !== 'new') continue;
      const base = r.suggested;
      const parent = basenameOf(r.path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '')).replace(/:$/, '');
      let name = [base, parent ? `${parent}-${base}` : ''].find((n) => n && !taken.has(n.toLowerCase()));
      for (let i = 2; !name; i += 1) if (!taken.has(`${base}-${i}`.toLowerCase())) name = `${base}-${i}`;
      taken.add(name.toLowerCase());
      r.name = name;
    }
  }

  function mergeWizardImports(candidates) {
    const kept = [];
    let capped = 0;
    let listed = 0;
    for (const c of candidates) {
      if (!c || typeof c.path !== 'string' || !c.path) continue;
      const status = WIZ_IMPORT_BADGES[c.status] ? c.status : 'problem';
      const suggested = typeof c.name === 'string' && c.name.trim() ? c.name.trim() : basenameOf(c.path);
      const fresh = {
        path: c.path, key: typeof c.key === 'string' ? c.key : '', status, suggested, name: suggested,
        problem: typeof c.problem === 'string' ? c.problem : '',
        liftedFrom: Array.isArray(c.liftedFrom) ? c.liftedFrom.filter((p) => typeof p === 'string') : [],
      };
      if (fresh.key && state.wizard.imports.some((r) => r.key === fresh.key && r.path !== fresh.path)) { listed += 1; continue; }
      kept.push(fresh);
      const at = state.wizard.imports.findIndex((r) => r.path === fresh.path);
      const wasJoinable = at >= 0 && state.wizard.imports[at].status !== 'problem';
      if (at >= 0) state.wizard.imports[at] = fresh; else state.wizard.imports.push(fresh);
      const picked = state.wizard.selectedPaths.includes(fresh.path);
      if (status === 'problem') {
        if (picked) state.wizard.selectedPaths = state.wizard.selectedPaths.filter((p) => p !== fresh.path);
        continue;
      }
      if (picked || wasJoinable) continue;
      if (state.wizard.selectedPaths.length < WORKSPACE_MAX_PROJECTS) state.wizard.selectedPaths = [...state.wizard.selectedPaths, fresh.path];
      else capped += 1;
    }
    assignImportNames();
    return { kept, capped, listed };
  }

  function renderWizardImports() {
    const host = el.wizImportList;
    if (!host) return;
    host.replaceChildren();
    const rows = state.wizard.imports;
    host.hidden = !rows.length;
    for (const r of [...rows.filter((x) => x.status !== 'problem'), ...rows.filter((x) => x.status === 'problem')]) {
      const row = document.createElement('label');
      row.className = 'wiz-proj opt-row wiz-import-row';
      row.dataset.status = r.status;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'wiz-import-cb';
      cb.value = r.path;
      cb.disabled = r.status === 'problem';
      cb.checked = !cb.disabled && state.wizard.selectedPaths.includes(r.path);
      cb.addEventListener('change', () => setWizardPicked(r.path, cb.checked));
      const name = document.createElement('span');
      name.className = 'opt-name';
      name.textContent = r.name || basenameOf(r.path);
      const sub = document.createElement('span');
      sub.className = 'opt-sub';
      sub.textContent = r.path;
      const [tone, label] = WIZ_IMPORT_BADGES[r.status];
      const badge = document.createElement('span');
      badge.className = `badge ${tone}`;
      badge.textContent = label;
      row.append(cb, name, sub, badge);
      if (r.status === 'registered' && state.projects.some((p) => p && p.path === r.path && p.teamMemoryOffer)) row.appendChild(teamMemoryMark());
      const why = r.status === 'problem' ? r.problem
        : r.liftedFrom.length ? `Repository top folder of ${r.liftedFrom.join(', ')}` : '';
      if (why) {
        const note = document.createElement('span');
        note.className = 'wiz-import-why';
        note.textContent = why;
        row.appendChild(note);
      }
      host.appendChild(row);
    }
  }

  async function importWizardPaths({ paths = [], text = '' } = {}) {
    const wiz = state.wizard;
    if (wiz.importing) { setWizImportHint('Still looking at the last paths: add these again in a moment.', 'err'); return false; }
    wiz.importing = true;
    setWizImportBusy(true);
    setWizImportHint('Looking…');
    try {
      const { ok, status, data } = await jsonResult('POST', '/api/workspaces/import-candidates', { paths, text, depth: el.wizImportDeep && el.wizImportDeep.checked ? 2 : 1 });
      if (state.wizard !== wiz) return false;
      if (!ok) { setWizImportHint(refusalText(status, data, 'GET'), 'err'); return false; }
      const candidates = Array.isArray(data.candidates) ? data.candidates : [];
      const { kept, capped, listed } = mergeWizardImports(candidates);
      if (typeof data.workspaceName === 'string' && data.workspaceName && el.wizName && !el.wizName.value.trim()) {
        el.wizName.value = data.workspaceName;
        state.wizard.name = data.workspaceName;
      }
      renderWizardImports();
      renderWizardProjects();
      setWizImportHint(importSummary(kept, { capped, listed, truncated: data.truncated === true }));
      return true;
    } finally {
      wiz.importing = false;
      if (state.wizard === wiz) setWizImportBusy(false);
    }
  }

  async function addWizardImports() {
    if (el.folderBrowser && !el.folderBrowser.classList.contains('hidden')) return;
    setWizImportBusy(true);
    try {
      const data = await pickFolder('repos', { multiple: true });
      if (data.status === 'picked' && pickedPaths(data).length) await importWizardPaths({ paths: pickedPaths(data) });
      else if (data.status === 'canceled') {}
      else if (data.status === 'busy') setWizImportHint('A folder dialog is already open. Finish or cancel it first.', 'err');
      else {
        await openFolderBrowser('', (p) => { void importWizardPaths({ paths: [p] }); },
          { multiple: true, onSelectMany: (paths) => { void importWizardPaths({ paths }); } });
      }
    } finally {
      if (!state.wizard.importing) setWizImportBusy(false);
    }
  }

  async function addWizardPastedPaths() {
    const text = el.wizImportPaste ? el.wizImportPaste.value : '';
    if (!text.trim()) { setWizImportHint('Paste one path per line first.', 'err'); return; }
    if (await importWizardPaths({ text }) && el.wizImportPaste.value === text) el.wizImportPaste.value = '';
  }

  async function registerWizardImports(paths) {
    const picked = new Set(paths);
    const rows = state.wizard.imports.filter((r) => r.status === 'new' && picked.has(r.path));
    if (!rows.length) return null;
    // Why: Names set at import go stale: after a name clash every retry would send the refused name again.
    assignImportNames();
    const { ok, status, data } = await jsonResult('POST', '/api/projects/bulk', { projects: rows.map((r) => ({ name: r.name, path: r.path })) });
    if (!status) return refusalText(status, data);
    if (!ok) return `projects not added: ${refusalText(status, data)}`;
    if (!Array.isArray(data.results)) return `projects not added: ${data.error || `HTTP ${status}`}`;
    if (Array.isArray(data.projects)) state.projects = data.projects;
    const refused = [];
    for (const r of Array.isArray(data.results) ? data.results : []) {
      const row = rows[r.index];
      if (!row) continue;
      if (r.status === 'added') { row.status = 'registered'; if (r.name) row.name = r.name; } else if (/already registered/.test(r.reason || '')) row.status = 'registered';
      else refused.push(`${row.path} (${r.reason || 'not added'})`);
    }
    renderWizardProjects();
    renderWizardImports();
    renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || '');
    return refused.length ? `not added as projects: ${refused.join('; ')}` : null;
  }

  async function paintWizardModels() {
    const [catalog, settings] = await Promise.all([fetchTitleModelCatalog(), jsonResult('GET', '/api/settings')]);
    wizModelCatalog = catalog;
    const data = settings.ok ? settings.data : {};
    wizScanData = data;
    wizScanTouched = false;
    wizEngineTouched = false;
    const shown = scanEngineShown({ settingsPick: data.workspaceScan, runEngine: data.runEngine });
    wizScanPickNeeded = shown === 'claude' ? !data.workspaceScanFromRole : false;
    let pick = scanModelsFrom(data);
    // Why: An empty catalog is a failed read: replacing the stored model then scans with another one.
    if (wizModelCatalog.length && !wizModelCatalog.some((m) => m && m.id === pick.scanModel)) {
      const def = scanModelsFrom({ workspaceScanDefault: data.workspaceScanDefault });
      pick = { ...pick, scanModel: def.scanModel, scanEffort: def.scanEffort };
    }
    paintScanModelPickers(WIZ_MODEL_IDS, pick, wizModelCatalog, { engine: shown, data });
  }

  function renderWizardProjects() {
    const host = el.wizProjects;
    if (!host) return;
    host.innerHTML = '';
    const projects = Array.isArray(state.projects) ? state.projects : [];
    const usable = projects.filter((p) => p && p.exists);

    resetWizStep1Hint();

    projects.forEach((p) => {
      if (!p || !p.path) return;
      const row = document.createElement('label');
      row.className = 'wiz-proj opt-row' + (p.exists ? '' : ' missing');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'wiz-proj-cb';
      cb.value = p.path;
      cb.disabled = !p.exists;
      cb.checked = !cb.disabled && state.wizard.selectedPaths.includes(p.path);
      cb.addEventListener('change', () => setWizardPicked(p.path, cb.checked));
      const txt = document.createElement('span');
      txt.className = 'opt-name';
      txt.textContent = p.name;
      row.append(cb, txt);
      const kc = kindChip(document, projectKind(p));
      if (kc) row.appendChild(kc);
      if (p.path) {
        const sub = document.createElement('span');
        sub.className = 'opt-sub';
        sub.textContent = p.path;
        row.appendChild(sub);
      }
      if (!p.exists) {
        const badge = document.createElement('span');
        badge.className = 'badge red';
        badge.textContent = 'missing';
        row.appendChild(badge);
      }
      host.appendChild(row);
    });
    syncWizardStartEnabled();
  }

  function paintWizardSizeNote() {
    const note = el.wizSizeNote;
    if (!note) return;
    const count = state.wizard.selectedPaths.length;
    const level = workspaceSizeLevel(count);
    note.dataset.level = level;
    note.textContent = level === 'ok' ? '' : WIZ_SIZE_NOTES[level](count);
    note.hidden = level === 'ok';
  }

  function syncWizardStartEnabled() {
    const next = document.getElementById('wiz-start-scan');
    const count = state.wizard.selectedPaths.length;
    if (next) next.disabled = state.wizard.starting || count < 2 || count > WORKSPACE_MAX_PROJECTS;
    paintWizardSizeNote();
    syncWizardSelectAll();
  }

  function wizardUsableBoxes() {
    return el.wizProjects ? [...el.wizProjects.querySelectorAll('.wiz-proj-cb:not(:disabled)')] : [];
  }

  function syncWizardSelectAll() {
    const all = el.wizSelectAll;
    if (!all) return;
    const boxes = wizardUsableBoxes();
    const picked = boxes.filter((b) => b.checked).length;
    all.disabled = boxes.length < 2;
    all.checked = boxes.length > 0 && picked === boxes.length;
    all.indeterminate = picked > 0 && picked < boxes.length;
  }

  async function startWizardScan() {
    const name = el.wizName ? el.wizName.value.trim() : '';
    if (!name) { if (el.wizName) el.wizName.focus(); return; }
    const wiz = state.wizard;
    const paths = [...wiz.selectedPaths];
    const count = paths.length;
    if (count < 2 || count > WORKSPACE_MAX_PROJECTS || wiz.starting) return;
    wiz.starting = true;
    if (el.wizStartScan) el.wizStartScan.disabled = true;
    try {
      const refused = await registerWizardImports(paths);
      if (state.wizard !== wiz) return;
      if (refused) { setWizStep1Error(refused); return; }
      await wizModelsPainted;
      if (state.wizard !== wiz) return;
      const read = readScanModelPickers(WIZ_MODEL_IDS);
      const body = {
        projectPaths: paths, name, ...(wizEngineTouched ? { engine: read.engine } : {}),
        ...(wizScanTouched || wizScanPickNeeded ? { models: scanPickToSend({ read, engineTouched: wizEngineTouched, storedPick: wizScanData.workspaceScan }) } : {}),
      };
      const out = await postWithAsks({
        post: (b) => postJson('/api/workspaces/scan', b), body,
        beforeSend: () => state.wizard === wiz,
        handlers: [scanEngineAsk(() => read.engine)],
      });
      if (out.lost) throw new Error(NO_ANSWER.detail, { cause: out.lost });
      if (out.ok && out.data.runId) { beginScanRun(out.data, name); return; }
      if (state.wizard !== wiz) return;
      if (out.data.code === 'SCAN_MODEL_REQUIRED') wizScanPickNeeded = true;
      setWizStep1Error(out.data.error || `Scan failed (${out.status})`, out.data.code);
    } catch (err) {
      if (state.wizard === wiz) setWizStep1Error(err.message);
    } finally {
      wiz.starting = false;
      syncWizardStartEnabled();
    }
  }

  function resetWizStep1Hint() {
    const hint = el.wizStep1Hint;
    if (!hint) return;
    hint.classList.remove('err');
    deps.claudeSignedOutHints.delete(hint);
    const paths = new Set((Array.isArray(state.projects) ? state.projects : []).filter((p) => p && p.exists).map((p) => p.path));
    for (const r of state.wizard.imports || []) if (r.status !== 'problem') paths.add(r.path);
    hint.textContent = paths.size < 2
      ? (gitOn() ? 'Pick at least two projects, or bring repositories in with Add… or the paste box above.' : 'Pick at least two projects.')
      : 'Select two or more projects to scan their interconnections.';
  }

  function setWizStep1Error(message, code) {
    const hint = el.wizStep1Hint;
    if (!hint) return;
    if (code === 'claude-signed-out') { showClaudeSignedOut(hint, resetWizStep1Hint); return; }
    deps.claudeSignedOutHints.delete(hint);
    hint.classList.add('err');
    if (code === 'SCAN_MODEL_REQUIRED') { hint.textContent = message; el.wizScanModel?.focus(); return; }
    hint.textContent = `Scan error: ${message}`;
  }

  function beginScanRun(data, name) {
    beginRun(data.runId, data.projectDir || '', data.title || `Workspace scan: ${name}`, {
      workspaceId: data.workspaceId, workspaceName: name, projectNames: data.projectNames,
    });
  }

  function wire() {
    if (el.wizScanModel) el.wizScanModel.addEventListener('change', () => paintScanEffort(WIZ_MODEL_IDS, el.wizScanEffort?.value || '', wizModelCatalog, document.getElementById(WIZ_MODEL_IDS.engine)?.value || 'claude'));
    wireScanEngineChange(WIZ_MODEL_IDS, { catalog: () => wizModelCatalog, data: () => wizScanData, touched: () => { wizEngineTouched = true; } });
    for (const k of SCAN_PICKER_KEYS) document.getElementById(WIZ_MODEL_IDS[k])?.addEventListener('change', () => { wizScanTouched = true; });

    if (el.wizSelectAll) el.wizSelectAll.addEventListener('change', () => {
      const on = el.wizSelectAll.checked;
      const set = new Set(state.wizard.selectedPaths);
      for (const cb of wizardUsableBoxes()) {
        cb.checked = on;
        if (on) set.add(cb.value); else set.delete(cb.value);
      }
      state.wizard.selectedPaths = [...set];
      renderWizardImports();
      syncWizardStartEnabled();
    });

    if (el.wizStartScan) el.wizStartScan.addEventListener('click', () => startWizardScan());
    if (el.wizClose) el.wizClose.addEventListener('click', () => { location.hash = 'new'; });
    if (el.wizName) el.wizName.addEventListener('input', () => { state.wizard.name = el.wizName.value; });
    if (el.wizImportAdd) el.wizImportAdd.addEventListener('click', () => { void addWizardImports(); });
    if (el.wizImportPasteAdd) el.wizImportPasteAdd.addEventListener('click', () => { void addWizardPastedPaths(); });
    if (el.wizImportPaste) el.wizImportPaste.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      if (el.wizImportPasteAdd && el.wizImportPasteAdd.disabled) return;
      void addWizardPastedPaths();
    });
  }

  return {
    resetWizard, enterWizard, renderWizardImports, importWizardPaths, renderWizardProjects, startWizardScan,
    beginScanRun, wire,
  };
}
