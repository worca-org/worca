import { failureText } from '../action-errors.mjs';
import { safeJson } from '../http.mjs';
import { LAST_PROJECT_KEY } from '../projects/folder-browser.mjs';
import { createProjectChange } from '../requirements-attach/target-change.mjs';

export function createProjectPicker({ host: el, deps, form }) {
  const { state, scheduleRunsPaint, paintPresetMenu, localStorage, reapplyPresetAfter } = deps;

  async function loadProjects(selectName, { quiet = false } = {}) {
    try {
      const res = await fetch('/api/projects');
      const data = await safeJson(res);
      if (quiet && !(data && Array.isArray(data.projects))) return;
      state.projects = data && Array.isArray(data.projects) ? data.projects : [];
      state.projectsLoaded = !!data && Array.isArray(data.projects); state.runsRoot = (data && data.runsRoot) || ''; state.runsRootDisplay = (data && data.runsRootDisplay) || state.runsRoot;
    } catch {
      if (quiet) return;
      state.projects = [];
    }
    form.paintNoProjectWorkDir();
    renderProjectOptions(selectName, { quiet });
    deps.askPanel?.pageChanged?.();
    deps.toolPanel?.onContextChange();
    if (state.presets.length) paintPresetMenu();
    if (state.runTargetAuto && state.runTarget === 'none' && state.projects.length) form.setRunTarget('project', { persist: false });
    scheduleRunsPaint();
  }

  function renderProjectOptions(selectName, { quiet = false, anew = false } = {}) {
    const before = quiet ? form.selectedProjectPath() : null;
    const keepAdd = quiet && el.projectSelect.value === '__add__';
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

    const idx = state.projects.findIndex((p) => p.name === want);
    if (keepAdd) add.selected = true;
    else if (idx >= 0) el.projectSelect.selectedIndex = idx + 1;
    else if (state.projects.length === 1 && state.projects[0].exists) el.projectSelect.selectedIndex = 1;
    else placeholder.selected = true;

    if (quiet && (state.runTarget !== 'project' || form.selectedProjectPath() === before)) return;
    if (anew) form.wantBranches();
    form.onProjectChanged();
  }

  let projectPrev = el.projectSelect.value;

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
        renderProjectOptions(name);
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
