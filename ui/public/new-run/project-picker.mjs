// ui/public/new-run/project-picker.mjs — the New run form's project select, and the panel under it that adds one. loadProjects also
// feeds every other page's list.
import { failureText } from '../action-errors.mjs';
import { safeJson } from '../http.mjs';
import { LAST_PROJECT_KEY } from '../projects/folder-browser.mjs';
import { createProjectChange } from '../requirements-attach/target-change.mjs';

// No inline project-delete here. Removing a project is rare and destructive, so it lives in the Projects view
// (deleteProject, with the app's confirmModal) — mirroring workspaces, whose removal has always lived in the Workspaces
// view. The picker's hint links there.
export function createProjectPicker({ host: el, deps, form }) {
  const { state, scheduleRunsPaint, paintPresetMenu, localStorage, reapplyPresetAfter } = deps;

  async function loadProjects(selectName, { quiet = false } = {}) {
    try {
      const res = await fetch('/api/projects');
      const data = await safeJson(res);
      if (quiet && !(data && Array.isArray(data.projects))) return;   // a failed background refresh keeps what New run shows
      state.projects = data && Array.isArray(data.projects) ? data.projects : [];
      state.projectsLoaded = !!data && Array.isArray(data.projects); state.runsRoot = (data && data.runsRoot) || ''; state.runsRootDisplay = (data && data.runsRootDisplay) || state.runsRoot;
    } catch {
      if (quiet) return;
      state.projects = [];
    }
    form.paintNoProjectWorkDir();
    renderProjectOptions(selectName, { quiet });
    deps.askPanel?.pageChanged?.();   // Ask worca beside the page: a project page's chip and scope name the project now
    deps.toolPanel?.onContextChange();   // the tool panel too: a project page has its context only once this list knows the project
    if (state.presets.length) paintPresetMenu();   // pinned presets' group labels name the projects
    // P3-D7: the automatic No project default (no stored choice, no project at boot) gives way to the first project.
    if (state.runTargetAuto && state.runTarget === 'none' && state.projects.length) form.setRunTarget('project', { persist: false });
    scheduleRunsPaint();
  }

  /** `anew`: a new run on that project, so a branch the form was filled in with before does not count, on the same project too. */
  function renderProjectOptions(selectName, { quiet = false, anew = false } = {}) {
    const before = quiet ? form.selectedProjectPath() : null;   // quiet: a background refresh keeps New run's state
    const keepAdd = quiet && el.projectSelect.value === '__add__';   // the inline "+ Add project…" form is open
    // quiet: the option selected NOW wins (a pick made while the refresh's GET was in flight is the user's latest).
    const cur = quiet ? el.projectSelect.options[el.projectSelect.selectedIndex] : null;
    const want = (cur && cur.dataset.name) || selectName || localStorage.getItem(LAST_PROJECT_KEY) || '';
    el.projectSelect.innerHTML = '';

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.disabled = true;
    placeholder.textContent = state.projects.length ? 'Select a project…' : 'No projects yet';
    el.projectSelect.appendChild(placeholder);

    state.projects.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.path;
      opt.dataset.name = p.name;
      opt.textContent = p.exists ? p.name : `${p.name} (missing)`;
      el.projectSelect.appendChild(opt);
    });

    const add = document.createElement('option');
    add.value = '__add__';
    add.textContent = 'Add project…';
    el.projectSelect.appendChild(add);

    // Restore by index (not value) so duplicate paths can't pick the wrong name.
    const idx = state.projects.findIndex((p) => p.name === want);
    if (keepAdd) add.selected = true;
    else if (idx >= 0) el.projectSelect.selectedIndex = idx + 1; // +1 past the placeholder
    else if (state.projects.length === 1 && state.projects[0].exists) el.projectSelect.selectedIndex = 1;   // nothing to choose between
    else placeholder.selected = true;

    // quiet: only New run's own project choice reloads its state (Workspace / No project hide the select)
    if (quiet && (state.runTarget !== 'project' || form.selectedProjectPath() === before)) return;
    if (anew) form.wantBranches();
    form.onProjectChanged();
  }

  // The project the page last APPLIED (onProjectChanged records it). A Cancel restores this, never a value captured by
  // a focus event: code sets the select too (load, presets, add project, the `#` Tab cycle, the attach picker).
  let projectPrev = el.projectSelect.value;

  /** A person's project choice: asks before it removes attached features, lifts the run target to Project inside the answer. */
  const applyNewRunProject = createProjectChange({
    store: form.newRunAttachStore, getRunTarget: () => state.runTarget, setRunTarget: (t) => form.setRunTarget(t), getApplied: () => projectPrev,
    setSelect: (path) => { el.projectSelect.value = path; hideAddProject(); },
    reapply: () => reapplyPresetAfter(form.onProjectChanged()),
    ask: () => form.askNewRunRemoveFeatures(),
  });

  function openAddProject() {
    el.addProject.classList.remove('hidden');
    el.newProjectName.value = '';
    el.newProjectPath.value = '';
    setAddMsg('');
    el.newProjectName.focus();
  }

  function hideAddProject() {
    el.addProject.classList.add('hidden');
  }

  function setAddMsg(text, kind) {
    el.addProjectMsg.textContent = text || '';
    el.addProjectMsg.className = 'hint' + (kind ? ' ' + kind : '');
  }

  function wireProjectPicker() {
    for (const ev of ['focus', 'pointerdown']) el.projectSelect.addEventListener(ev, () => { projectPrev = el.projectSelect.value; });
    el.projectSelect.addEventListener('change', () => {
      if (el.projectSelect.value === '__add__') {
        openAddProject();
        return;
      }
      hideAddProject();
      const prev = projectPrev;
      const path = el.projectSelect.value;
      void form.guardNewRunScope(() => reapplyPresetAfter(form.onProjectChanged()), () => { el.projectSelect.value = prev; }, path !== prev);
    });
    el.addProjectCancel.addEventListener('click', () => {
      hideAddProject();
      renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || '');
    });
    el.addProjectSave.addEventListener('click', async () => {
      const name = el.newProjectName.value.trim();
      const projPath = el.newProjectPath.value.trim();
      if (!name) return setAddMsg('Name is required.', 'err');
      if (!projPath) return setAddMsg('Path is required.', 'err');
      el.addProjectSave.disabled = true;
      try {
        const res = await fetch('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, path: projPath }),
        });
        const data = await safeJson(res);
        if (!res.ok) {
          setAddMsg(data.error || `HTTP ${res.status}`, 'err');
          return;
        }
        state.projects = Array.isArray(data.projects) ? data.projects : state.projects;
        hideAddProject();
        renderProjectOptions(name); // auto-select the newly added project
      } catch (e) {
        setAddMsg(failureText(e), 'err');
      } finally {
        el.addProjectSave.disabled = false;
      }
    });
  }

  return {
    loadProjects, renderProjectOptions, get projectPrev() { return projectPrev; }, set projectPrev(v) { projectPrev = v; },
    applyNewRunProject, hideAddProject, setAddMsg, wireProjectPicker,
  };
}
