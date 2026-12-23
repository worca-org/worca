// ui/public/workspace-map/wizard.mjs — creating a workspace: a name, the projects to put in it, and the scan that maps them.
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

// ---- Creation wizard -------------------------------------------------------

// Import rows' badges, by status (one row: [badge colour, text]). Not green for "new": a ticked
// .opt-row is filled with --green-bg, and a green badge would lose its pill there.
const WIZ_IMPORT_BADGES = { new: ['blue', 'new'], registered: ['grey', 'already a project'], problem: ['red', "can't join"] };

// The import hint: what one answer did to the review list (the rows merged, plus the ones skipped
// because their repository is listed already).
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

// Workspace size: one line under the list once the pick passes 10 (a bit big) or 20 (big);
// past 40 it turns red and Scan stays off. data-level drives the tone; hidden when nothing to say.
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
  // The wizard's Models column paint in flight (enterWizard): Scan awaits it, so a quick click never
  // sends the four still-empty selects (the scan route answers 400 to an empty pick).
  let wizModelsPainted = Promise.resolve();
  // The wizard stores a scan pick on the new workspace only when one is needed: the user changed a picker, or no
  // Everyday tasks role covers the scan (a re-scan would then ask for a model). Otherwise its re-scans follow the role.
  let wizScanTouched = false;
  let wizScanPickNeeded = true;
  // The wizard's Engine select was changed (the POST then names the engine), and the Settings GET it painted from.
  let wizEngineTouched = false;
  let wizScanData = {};

  // Reset the ephemeral wizard state.
  function resetWizard() {
    state.wizard = { name: '', selectedPaths: [], starting: false, imports: [], importing: false };
  }

  // Every entry starts clean: the wizard collects a name, the projects and what the import found.
  async function enterWizard() {
    resetWizard();
    if (el.wizName) el.wizName.value = '';
    if (el.wizImportPaste) el.wizImportPaste.value = '';
    if (el.wizImportDeep) el.wizImportDeep.checked = false;
    setWizImportHint('');
    setWizImportBusy(false);   // a request of the wizard just left may still run: it no longer owns the buttons
    renderWizardImports();
    if (!state.projects.length) await loadProjects();
    renderWizardProjects();
    wizModelsPainted = paintWizardModels();
  }

  // One selection, two lists: tick or clear `path` in state and in every wizard box for it
  // (a registered import row and its project row above share it). A disabled box (a problem row,
  // a missing project) never shows a tick.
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

  // Project names are unique, ignoring case (POST /api/projects/bulk skips a clash): a new row whose
  // name is taken gets its parent folder's name in front ("org-b-api"), then a number.
  function assignImportNames() {
    const taken = new Set((Array.isArray(state.projects) ? state.projects : []).map((p) => String((p && p.name) || '').toLowerCase()));
    for (const r of state.wizard.imports) {
      if (r.status !== 'new') continue;
      const base = r.suggested;
      // The parent folder's name; a Windows drive root (`C:\api`) gives "C", never "C:".
      const parent = basenameOf(r.path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '')).replace(/:$/, '');
      let name = [base, parent ? `${parent}-${base}` : ''].find((n) => n && !taken.has(n.toLowerCase()));
      for (let i = 2; !name; i += 1) if (!taken.has(`${base}-${i}`.toLowerCase())) name = `${base}-${i}`;
      taken.add(name.toLowerCase());
      r.name = name;
    }
  }

  // Merge one answer's rows into the review list, one row per path: a fresh answer replaces an older
  // row, whose tick stays unless the path can no longer join. A new joinable row starts ticked while
  // the pick is under the member cap. → { kept: the rows merged, capped: joinable rows the cap left
  // unticked, listed: rows skipped because the list already holds their repository under another path }.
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
      // One row per repository too: a later answer can spell a listed repository another way (a
      // symlink, or its top folder for a subfolder), and the 2–40 count must not see it twice.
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
      if (picked || wasJoinable) continue;   // a re-import keeps the user's tick (or untick)
      if (state.wizard.selectedPaths.length < WORKSPACE_MAX_PROJECTS) state.wizard.selectedPaths = [...state.wizard.selectedPaths, fresh.path];
      else capped += 1;
    }
    assignImportNames();
    return { kept, capped, listed };
  }

  // The review list: rows that can join first (in the order found), then the ones that cannot, with
  // why. A registered row's box is the same pick as its project's row above (setWizardPicked).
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
      // Team memory E10: the repository's origin has a worca-memory branch (checked in the background after the add).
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

  // Ask the server what each path is (POST /api/workspaces/import-candidates) and merge the answer
  // into the review list. A .code-workspace file's name fills an EMPTY workspace name. → true on 200.
  // `wiz` pins the wizard this request belongs to: resetWizard() replaces state.wizard, so an answer
  // that arrives after the user left (and maybe re-entered) the wizard is dropped, never merged.
  async function importWizardPaths({ paths = [], text = '' } = {}) {
    const wiz = state.wizard;
    if (wiz.importing) { setWizImportHint('Still looking at the last paths: add these again in a moment.', 'err'); return false; }
    wiz.importing = true;
    setWizImportBusy(true);
    setWizImportHint('Looking…');
    try {
      const { ok, status, data } = await jsonResult('POST', '/api/workspaces/import-candidates', { paths, text, depth: el.wizImportDeep && el.wizImportDeep.checked ? 2 : 1 });
      if (state.wizard !== wiz) return false;
      if (!ok) { setWizImportHint(refusalText(status, data, 'GET'), 'err'); return false; }   // a look stores nothing
      const candidates = Array.isArray(data.candidates) ? data.candidates : [];
      const { kept, capped, listed } = mergeWizardImports(candidates);
      if (typeof data.workspaceName === 'string' && data.workspaceName && el.wizName && !el.wizName.value.trim()) {
        el.wizName.value = data.workspaceName;
        state.wizard.name = data.workspaceName;
      }
      renderWizardImports();
      renderWizardProjects();   // a registered row ticked its project above
      setWizImportHint(importSummary(kept, { capped, listed, truncated: data.truncated === true }));
      return true;
    } finally {
      wiz.importing = false;
      if (state.wizard === wiz) setWizImportBusy(false);
    }
  }

  // Add…: the system dialog (folders, and on macOS .code-workspace files too: purpose 'repos'),
  // else Worca's own folder browser (folders; a .code-workspace path goes in the paste box).
  async function addWizardImports() {
    // Worca's folder browser moves no focus: Enter on Add… behind it would reopen it and drop its ticks.
    if (el.folderBrowser && !el.folderBrowser.classList.contains('hidden')) return;
    setWizImportBusy(true);
    try {
      const data = await pickFolder('repos', { multiple: true });   // never throws
      if (data.status === 'picked' && pickedPaths(data).length) await importWizardPaths({ paths: pickedPaths(data) });
      else if (data.status === 'canceled') { /* the user dismissed the dialog */ }
      else if (data.status === 'busy') setWizImportHint('A folder dialog is already open. Finish or cancel it first.', 'err');
      else {
        await openFolderBrowser('', (p) => { void importWizardPaths({ paths: [p] }); },
          { multiple: true, onSelectMany: (paths) => { void importWizardPaths({ paths }); } });
      }
    } finally {
      if (!state.wizard.importing) setWizImportBusy(false);
    }
  }

  // Add paths (or Ctrl/Cmd+Enter in the box): the box clears once the server has answered, unless
  // the user changed it meanwhile (a line typed while the request ran is kept).
  async function addWizardPastedPaths() {
    const text = el.wizImportPaste ? el.wizImportPaste.value : '';
    if (!text.trim()) { setWizImportHint('Paste one path per line first.', 'err'); return; }
    if (await importWizardPaths({ text }) && el.wizImportPaste.value === text) el.wizImportPaste.value = '';
  }

  // Register the `new` rows among `paths` (the scan's members) as projects (POST /api/projects/bulk,
  // answered row by row) before the scan names them. → null when every one is a project now, else
  // the text to show (no scan).
  async function registerWizardImports(paths) {
    const picked = new Set(paths);
    const rows = state.wizard.imports.filter((r) => r.status === 'new' && picked.has(r.path));
    if (!rows.length) return null;
    assignImportNames();   // against the freshest project list (a retry after a name clash)
    const { ok, status, data } = await jsonResult('POST', '/api/projects/bulk', { projects: rows.map((r) => ({ name: r.name, path: r.path })) });
    // No per-row answer is no registration: the scan must not run on rows that never became projects.
    if (!status) return refusalText(status, data);
    if (!ok) return `projects not added: ${refusalText(status, data)}`;
    if (!Array.isArray(data.results)) return `projects not added: ${data.error || `HTTP ${status}`}`;
    if (Array.isArray(data.projects)) state.projects = data.projects;
    const refused = [];
    for (const r of Array.isArray(data.results) ? data.results : []) {
      const row = rows[r.index];
      if (!row) continue;
      if (r.status === 'added') { row.status = 'registered'; if (r.name) row.name = r.name; }
      // Registered meanwhile (another tab, or a worktree of a repository this batch added): the scan
      // de-duplicates members by repository, so the row joins as it is.
      else if (/already registered/.test(r.reason || '')) row.status = 'registered';
      else refused.push(`${row.path} (${r.reason || 'not added'})`);
    }
    renderWizardProjects();
    renderWizardImports();
    renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || '');   // New pipeline lists them too
    return refused.length ? `not added as projects: ${refused.join('; ')}` : null;
  }

  // The Models column starts from Settings › Runs › Workspaces every time the wizard opens.
  async function paintWizardModels() {
    const [catalog, settings] = await Promise.all([fetchTitleModelCatalog(), jsonResult('GET', '/api/settings')]);
    wizModelCatalog = catalog;
    const data = settings.ok ? settings.data : {};   // without them: the fallback pick below
    wizScanData = data;
    wizScanTouched = false;
    wizEngineTouched = false;
    const shown = scanEngineShown({ settingsPick: data.workspaceScan, runEngine: data.runEngine });
    // Off Claude the server resolves its own fallbacks and answers 428 when none fits (that marks the pick needed).
    wizScanPickNeeded = shown === 'claude' ? !data.workspaceScanFromRole : false;
    let pick = scanModelsFrom(data);
    // A stored scan model that left the catalog is never offered as this scan's pick: the scan
    // route checks a SENT pick strictly (400), so it would refuse every scan. Start from the
    // default scan model instead — what a Re-scan does with the same stale setting.
    // An EMPTY catalog is a failed GET, not an empty catalog: it condemns nothing.
    if (wizModelCatalog.length && !wizModelCatalog.some((m) => m && m.id === pick.scanModel)) {
      const def = scanModelsFrom({ workspaceScanDefault: data.workspaceScanDefault });
      pick = { ...pick, scanModel: def.scanModel, scanEffort: def.scanEffort };
    }
    paintScanModelPickers(WIZ_MODEL_IDS, pick, wizModelCatalog, { engine: shown, data });
  }

  // Render one checkbox per onboarded project (disabled for !exists). Pre-checks
  // anything already in selectedPaths (re-scan). Enables Start only at 2+.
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
      // .opt-row puts the selection on the whole row, so a picked project reads
      // from across the list and "missing" stops looking like "just unchecked".
      row.className = 'wiz-proj opt-row' + (p.exists ? '' : ' missing');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'wiz-proj-cb';
      cb.value = p.path;
      cb.disabled = !p.exists;
      cb.checked = !cb.disabled && state.wizard.selectedPaths.includes(p.path);   // setWizardPicked never clears a disabled box
      cb.addEventListener('change', () => setWizardPicked(p.path, cb.checked));
      const txt = document.createElement('span');
      txt.className = 'opt-name';
      txt.textContent = p.name;
      row.append(cb, txt);
      const kc = kindChip(document, projectKind(p));   // a Folder project can be a member
      if (kc) row.appendChild(kc);
      if (p.path) {
        const sub = document.createElement('span');
        sub.className = 'opt-sub';
        sub.textContent = p.path;
        row.appendChild(sub);
      }
      // the parenthetical became a badge: same word, but it now reads as state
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
    // A workspace holds 2–40 projects: Scan stays off outside that range.
    if (next) next.disabled = state.wizard.starting || count < 2 || count > WORKSPACE_MAX_PROJECTS;
    paintWizardSizeNote();
    syncWizardSelectAll();
  }

  // The enabled (existing) project checkboxes: the only rows Select all may touch.
  function wizardUsableBoxes() {
    return el.wizProjects ? [...el.wizProjects.querySelectorAll('.wiz-proj-cb:not(:disabled)')] : [];
  }

  // Select all reads checked when every usable project is picked, indeterminate when some are.
  function syncWizardSelectAll() {
    const all = el.wizSelectAll;
    if (!all) return;
    const boxes = wizardUsableBoxes();
    const picked = boxes.filter((b) => b.checked).length;
    all.disabled = boxes.length < 2;
    all.checked = boxes.length > 0 && picked === boxes.length;
    all.indeterminate = picked > 0 && picked < boxes.length;
  }

  // The team-metrics home is no longer a wizard step: POST /api/workspaces adopts the one
  // member that already records (autoMetricsHome), and every other case is "Choose…" on the
  // workspace card — so creating a workspace never blocks on a feature most users have not
  // turned on, and a member that is not a git repository no longer fails the flow.

  // Start the Workspace scan run and follow it on Running. The server creates the
  // workspace when the run finishes, so the wizard is done the moment the run starts.
  async function startWizardScan() {
    const name = el.wizName ? el.wizName.value.trim() : '';
    if (!name) { if (el.wizName) el.wizName.focus(); return; }
    const wiz = state.wizard;   // resetWizard() replaces it if the user leaves while this runs
    // The members are what is ticked NOW: a tick or an import answer that lands while the new rows
    // register would join unregistered and unreviewed.
    const paths = [...wiz.selectedPaths];
    const count = paths.length;
    if (count < 2 || count > WORKSPACE_MAX_PROJECTS || wiz.starting) return;
    wiz.starting = true;
    if (el.wizStartScan) el.wizStartScan.disabled = true;
    try {
      // Ticked import rows that are not projects yet become projects first: a workspace's members
      // are projects like any other (runs, metrics, the New pipeline list).
      const refused = await registerWizardImports(paths);
      if (state.wizard !== wiz) return;
      if (refused) { setWizStep1Error(refused); return; }
      await wizModelsPainted;   // never rejects (paintWizardModels catches its own fetches)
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
      if (out.data.code === 'SCAN_MODEL_REQUIRED') wizScanPickNeeded = true;   // the next Scan sends the pickers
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
    // Existing projects plus import rows that can join: what the user can tick right now.
    const paths = new Set((Array.isArray(state.projects) ? state.projects : []).filter((p) => p && p.exists).map((p) => p.path));
    for (const r of state.wizard.imports || []) if (r.status !== 'problem') paths.add(r.path);
    // Without git the Add… / paste box is hidden (data-needs-git): the hint names only the list.
    hint.textContent = paths.size < 2
      ? (gitOn() ? 'Pick at least two projects, or bring repositories in with Add… or the paste box above.' : 'Pick at least two projects.')
      : 'Select two or more projects to scan their interconnections.';
  }

  // Any other refusal keeps the "Scan error: …" text.
  function setWizStep1Error(message, code) {
    const hint = el.wizStep1Hint;
    if (!hint) return;
    if (code === 'claude-signed-out') { showClaudeSignedOut(hint, resetWizStep1Hint); return; }
    deps.claudeSignedOutHints.delete(hint);
    hint.classList.add('err');
    // No model fits the scan's engine: the server's sentence says what to do, and the model picker is where.
    if (code === 'SCAN_MODEL_REQUIRED') { hint.textContent = message; el.wizScanModel?.focus(); return; }
    hint.textContent = `Scan error: ${message}`;
  }

  // A scan run starts like any run this tab started: its card on Running.
  function beginScanRun(data, name) {
    beginRun(data.runId, data.projectDir || '', data.title || `Workspace scan: ${name}`, {
      workspaceId: data.workspaceId, workspaceName: name, projectNames: data.projectNames,
    });
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    if (el.wizScanModel) el.wizScanModel.addEventListener('change', () => paintScanEffort(WIZ_MODEL_IDS, el.wizScanEffort?.value || '', wizModelCatalog, document.getElementById(WIZ_MODEL_IDS.engine)?.value || 'claude'));
    wireScanEngineChange(WIZ_MODEL_IDS, { catalog: () => wizModelCatalog, data: () => wizScanData, touched: () => { wizEngineTouched = true; } });
    for (const k of SCAN_PICKER_KEYS) document.getElementById(WIZ_MODEL_IDS[k])?.addEventListener('change', () => { wizScanTouched = true; });

    // Check or clear every usable project at once; a missing project's selection is left as is.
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
      if (el.wizImportPasteAdd && el.wizImportPasteAdd.disabled) return;   // a pick or an import is running
      void addWizardPastedPaths();
    });
  }

  return {
    resetWizard, enterWizard, renderWizardImports, importWizardPaths, renderWizardProjects, startWizardScan,
    beginScanRun, wire,
  };
}
