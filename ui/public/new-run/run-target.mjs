import { capabilitiesOf } from '../../../src/shared/workflow-capabilities.mjs';
import { freshSyncState } from '../branch-sync.mjs';
import { gitOn } from '../git-gate.mjs';
import { $$ } from '../page-util.mjs';
import { LAST_PROJECT_KEY } from '../projects/folder-browser.mjs';
import { projectKind } from '../run-kind.mjs';

export const LAST_TARGET_KEY = 'worca-cc.runTarget';
export const LAST_WORKSPACE_KEY = 'worca-cc.lastWorkspace';

const RUN_TARGETS = ['none', 'project', 'workspace'];

export function createRunTarget({ host: el, deps, form }) {
  const {
    state, localStorage, schedulePolicyLine, loadWorkspaces, reapplyPresetAfter, checkedHold, presetHumanInLoop, schedulePresetCheck,
  } = deps;

  function selectedProjectPath() {
    if (state.runTarget === 'none') return '';
    const v = el.projectSelect.value;
    return !v || v === '__add__' ? '' : v;
  }

  function selectedProjectName() {
    const opt = el.projectSelect.selectedOptions && el.projectSelect.selectedOptions[0];
    return opt && opt.dataset ? opt.dataset.name || '' : '';
  }

  function selectedProjectRow() {
    const i = el.projectSelect.selectedIndex - 1; return i >= 0 ? state.projects[i] || null : null;
  }
  function formWorkMode() {
    if (state.runTarget === 'none') return 'none';
    if (state.runTarget === 'workspace') { const w = state.workspaces.find((x) => x && x.id === state.selectedWorkspaceId); return w && Array.isArray(w.vcs) && w.vcs.length && w.vcs.every((v) => v === 'none') ? 'folder' : ''; }
    const p = selectedProjectRow(); return p && (projectKind(p) === 'folder' || !gitOn()) ? 'folder' : '';
  }
  function paintFormWorkMode() {
    const mode = formWorkMode();
    if (mode) el.form.dataset.workMode = mode; else delete el.form.dataset.workMode;
    return mode;
  }

  function onProjectChanged() {
    form.projectPrev = el.projectSelect.value;
    const path = selectedProjectPath();
    if (state.runTarget !== 'workspace') form.keepWantedFor(state.runTarget === 'project' ? path : '');
    paintFormWorkMode();
    form.showEngineRefusal(null);
    state.engineTouched = false;
    state.execEnvTouched = false;
    if (state.runTarget !== 'workspace') {
      state.sync = freshSyncState(state.sync.gen + 1);
      form.syncHasRemote = null;
    }
    form.paintBranches();
    if (state.activePluginSource && state.activePluginSource.multiProfile) {
      form.mountPluginSourcePane(state.activePluginSource);
    }
    if (path) {
      state.projectDir = path;
      localStorage.setItem(LAST_PROJECT_KEY, selectedProjectName());
      const cfgLoad = form.loadConfig(path);
      void form.loadRunDefaults(path);
      form.refreshBranches(path);
      schedulePolicyLine();
      return cfgLoad;
    } else {
      schedulePolicyLine();
      state.projectDir = '';
      const cfgLoad = form.loadConfig('');
      void form.loadRunDefaults('');
      form.refreshBranches('');
      return cfgLoad;
    }
  }

  function selectedProjectKey() {
    const path = selectedProjectPath();
    const p = path ? state.projects.find((x) => x && x.path === path) : null;
    return p ? p.key : '';
  }

  function paintNoProjectWorkDir() {
    if (!el.noProjectWorkDir) return;
    const root = state.runsRootDisplay || ''; const sep = root.includes('\\') ? '\\' : '/';
    el.noProjectWorkDir.value = root ? `${root}${sep}<new run>${sep}work` : '';
  }
  function paintNeedsRepoNote() {
    if (!el.needsRepoNote) return;
    const o = el.workflowSelect && el.workflowSelect.selectedOptions[0];
    el.needsRepoNote.hidden = !(state.runTarget === 'none' && o && o.dataset.needsRepo === '1');
  }

  function setRunTarget(target, { persist = true } = {}) {
    let cfgLoad;
    const t = RUN_TARGETS.includes(target) ? target : 'project';
    state.runTarget = t;
    state.runTargetAuto = !persist;
    paintFormWorkMode();
    form.showEngineRefusal(null);
    state.engineTouched = false;
    state.execEnvTouched = false;
    if (persist) localStorage.setItem(LAST_TARGET_KEY, t);
    void form.loadRunDefaults(t === 'workspace' || t === 'none' ? '' : (state.projectDir || ''));
    schedulePolicyLine();

    $$('#target-seg button[data-target]').forEach((b) => {
      const on = b.dataset.target === t;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const radio = (el.targetRadios || []).find((r) => r.value === t);
    if (radio) radio.checked = true;

    if (el.targetProjectPane) el.targetProjectPane.classList.toggle('hidden', t !== 'project');
    if (el.targetWorkspacePane) el.targetWorkspacePane.classList.toggle('hidden', t !== 'workspace');
    if (el.targetNonePane) el.targetNonePane.classList.toggle('hidden', t !== 'none');
    paintNeedsRepoNote();
    if (t === 'none') { paintNoProjectWorkDir(); form.setPendingSchedule(null); }
    const projectScopeBtn = el.memoryScopeSeg && el.memoryScopeSeg.querySelector('button[data-scope="project"]');
    if (projectScopeBtn) projectScopeBtn.hidden = t === 'none';
    if (t === 'none' && state.memoryScope === 'project') form.setMemoryScope('global');

    if (t === 'workspace') {
      form.keepWantedFor(state.selectedWorkspaceId);
      form.showWorkspaceBranchPlaceholder();
      cfgLoad = form.loadConfig('');
      ensureWorkspaceOptions();
      if (state.activePluginSource && state.activePluginSource.multiProfile) {
        form.mountPluginSourcePane(state.activePluginSource);
      }
    } else {
      if (el.btProjectRow) el.btProjectRow.hidden = false;
      if (el.sourceBranch) el.sourceBranch.disabled = false;
      if (el.wsSourceBranches) { el.wsSourceBranches.classList.add('hidden'); el.wsSourceBranches.innerHTML = ''; }
      cfgLoad = onProjectChanged();
    }
    form.syncPreviousBranchEverywhere();
    form.paintBranches();
    return cfgLoad;
  }

  async function ensureWorkspaceOptions({ keepMembers = false } = {}) {
    const sel = el.workspaceSelect;
    if (!sel) return;
    if (!state.workspaces.length) await loadWorkspaces();
    const shown = state.selectedWorkspaceId;

    sel.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.disabled = true;
    placeholder.textContent = state.workspaces.length ? 'Select a workspace…' : 'No workspaces yet';
    sel.appendChild(placeholder);

    const want = state.selectedWorkspaceId || localStorage.getItem(LAST_WORKSPACE_KEY) || '';
    let restored = false;
    for (const w of state.workspaces) {
      if (!w || !w.id) continue;
      const incomplete = Array.isArray(w.exists) && w.exists.some((e) => !e);
      const opt = document.createElement('option');
      opt.value = w.id;
      opt.dataset.name = w.name || '';
      opt.textContent = (w.name || w.id) + (incomplete ? ' (incomplete)' : '');
      if (incomplete) opt.disabled = true;
      sel.appendChild(opt);
      if (!incomplete && w.id === want) { opt.selected = true; restored = true; }
    }
    if (restored) {
      state.selectedWorkspaceId = want;
      localStorage.setItem(LAST_WORKSPACE_KEY, want);
    } else {
      state.selectedWorkspaceId = '';
      placeholder.selected = true;
    }
    if (state.runTarget === 'workspace') { void form.refreshRunTagDims(); void form.runPrFields().refresh(); }
    // Why: A background refresh must not rebuild the member rows: the branches picked there would be lost.
    if (keepMembers && state.selectedWorkspaceId && state.selectedWorkspaceId === shown) return;
    form.renderWorkspaceMembers();
    form.renderWorkspaceSourceBranches();
  }

  function presetTargetNow() {
    if (state.runTarget === 'workspace') {
      const id = (el.workspaceSelect && el.workspaceSelect.value) || '';
      return id ? { kind: 'workspace', ref: id } : null;
    }
    const dir = selectedProjectPath();
    const p = dir ? (state.projects || []).find((x) => x && x.path === dir) : null;
    return p && p.key ? { kind: 'project', ref: p.key } : null;
  }

  function wireRunTarget() {
    if (el.targetSeg) {
      $$('#target-seg button[data-target]').forEach((btn) => {
        btn.addEventListener('click', () => { const prev = state.runTarget; void form.guardNewRunScope(() => reapplyPresetAfter(setRunTarget(btn.dataset.target)), () => {}, btn.dataset.target !== prev); });
      });
    }
    if (el.workspaceSelect) {
      let workspacePrev = el.workspaceSelect.value;
      for (const ev of ['focus', 'pointerdown']) el.workspaceSelect.addEventListener(ev, () => { workspacePrev = el.workspaceSelect.value; });
      const onWorkspaceChanged = () => {
        workspacePrev = el.workspaceSelect.value;
        state.selectedWorkspaceId = el.workspaceSelect.value || '';
        form.keepWantedFor(state.selectedWorkspaceId);
        void form.runPrFields().refresh();
        if (state.selectedWorkspaceId) localStorage.setItem(LAST_WORKSPACE_KEY, state.selectedWorkspaceId);
        state.wsHumanInLoop = true;
        if (state.runTarget === 'workspace' && capabilitiesOf(state.workflowId).decidesTopology && el.humanInLoop) el.humanInLoop.checked = presetHumanInLoop() ?? true;
        if (checkedHold() && !checkedHold().applying) schedulePresetCheck();
        form.renderWorkspaceMembers();
        form.renderWorkspaceSourceBranches();
        schedulePolicyLine();
        if (state.runTarget === 'workspace') void form.refreshRunTagDims();
        if (state.activePluginSource && state.activePluginSource.multiProfile) {
          form.mountPluginSourcePane(state.activePluginSource);
        }
      };
      el.workspaceSelect.addEventListener('change', () => {
        const prev = workspacePrev;
        void form.guardNewRunScope(() => { onWorkspaceChanged(); }, () => { el.workspaceSelect.value = prev; form.keepWantedFor(prev); }, el.workspaceSelect.value !== prev);
      });
    }
  }

  return {
    selectedProjectPath, selectedProjectName, selectedProjectRow, selectedProjectKey, formWorkMode, paintFormWorkMode, onProjectChanged,
    paintNoProjectWorkDir, paintNeedsRepoNote, setRunTarget, ensureWorkspaceOptions, presetTargetNow, wireRunTarget,
  };
}
