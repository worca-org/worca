// ui/public/new-run/run-target.mjs — what a New run runs over: a project, a workspace or no project, and everything a change of it
// reads again.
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
    if (state.runTarget === 'none') return '';   // P3: a run without a project reads no project's config, policy or branches
    const v = el.projectSelect.value;
    return !v || v === '__add__' ? '' : v;
  }

  function selectedProjectName() {
    const opt = el.projectSelect.selectedOptions && el.projectSelect.selectedOptions[0];
    return opt && opt.dataset ? opt.dataset.name || '' : '';
  }

  // Projects, any way: the selected project's registry row, by position (as renderProjectOptions restores it: paths can repeat).
  function selectedProjectRow() {
    const i = el.projectSelect.selectedIndex - 1; return i >= 0 ? state.projects[i] || null : null;
  }
  // 'folder' when the run would work on a copy: a Folder project, or any project while git is missing (U3). P3 extends it.
  function formWorkMode() {
    if (state.runTarget === 'none') return 'none';
    if (state.runTarget === 'workspace') { const w = state.workspaces.find((x) => x && x.id === state.selectedWorkspaceId); return w && Array.isArray(w.vcs) && w.vcs.length && w.vcs.every((v) => v === 'none') ? 'folder' : ''; }   // P5: every member a Folder project
    const p = selectedProjectRow(); return p && (projectKind(p) === 'folder' || !gitOn()) ? 'folder' : '';
  }
  // Sets or deletes #run-form[data-work-mode] (style.css hides the Branches block and every git-only control) and returns the mode.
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
    form.showEngineRefusal(null); // the refusal and any consent were for the OLD project's context
    state.engineTouched = false;
    state.execEnvTouched = false;
    // #527: a new project starts with no sync answer; the row stays hidden until branches-fresh. The members of a workspace keep
    // theirs: the list of projects can come after their rows are painted.
    if (state.runTarget !== 'workspace') {
      state.sync = freshSyncState(state.sync.gen + 1);
      form.syncHasRemote = null;
    }
    form.paintBranches();
    // The source profile is bound to the PROJECT, so a different project may pull
    // from a different tracker: re-resolve rather than keep listing the old one's.
    if (state.activePluginSource && state.activePluginSource.multiProfile) {
      form.mountPluginSourcePane(state.activePluginSource);
    }
    if (path) {
      state.projectDir = path;
      localStorage.setItem(LAST_PROJECT_KEY, selectedProjectName());
      const cfgLoad = form.loadConfig(path); // its tail repaints the workflow/guardrail pickers
      void form.loadRunDefaults(path);
      form.refreshBranches(path);            // a branch the form is filled in with holds meanwhile (wantBranches)
      schedulePolicyLine();             // team policy notes for the new target (design board 8)
      return cfgLoad;
    } else {
      schedulePolicyLine();
      state.projectDir = '';
      // No project yet: still load the built-in models so the picker isn't empty.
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

  // The read-only Works in value: where a run without a project works (the canvas words, home-relative — S22).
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

  // Toggle Project vs Workspace target. Persists the choice; in workspace mode
  // lazy-loads options and re-points the config panel at the built-in models. Returns the config load,
  // whose tail repaints the workflow/guardrail pickers — a caller that sets them next must await it.
  function setRunTarget(target, { persist = true } = {}) {
    let cfgLoad;
    const t = RUN_TARGETS.includes(target) ? target : 'project';
    state.runTarget = t;
    state.runTargetAuto = !persist;   // P3-D7: an automatic choice (never the user's) may change when projects arrive
    paintFormWorkMode();
    form.showEngineRefusal(null); // the refusal and any consent were for the OLD target's context
    state.engineTouched = false;
    state.execEnvTouched = false;
    if (persist) localStorage.setItem(LAST_TARGET_KEY, t);
    // A workspace run has no project layer: its default engine is the user's (review I3).
    void form.loadRunDefaults(t === 'workspace' || t === 'none' ? '' : (state.projectDir || ''));
    schedulePolicyLine();                     // debounced: reads the target selects once they settle

    // Segmented buttons + hidden radios (source of truth read at submit).
    $$('#target-seg button[data-target]').forEach((b) => {
      const on = b.dataset.target === t;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const radio = (el.targetRadios || []).find((r) => r.value === t);
    if (radio) radio.checked = true;

    // Panes are mutually exclusive; only the visible pane's value is read at submit.
    if (el.targetProjectPane) el.targetProjectPane.classList.toggle('hidden', t !== 'project');
    if (el.targetWorkspacePane) el.targetWorkspacePane.classList.toggle('hidden', t !== 'workspace');
    if (el.targetNonePane) el.targetNonePane.classList.toggle('hidden', t !== 'none');
    paintNeedsRepoNote();
    if (t === 'none') { paintNoProjectWorkDir(); form.setPendingSchedule(null); }
    // U13: Memory defragment runs with No project on global memory only (CONTRACT §3).
    const projectScopeBtn = el.memoryScopeSeg && el.memoryScopeSeg.querySelector('button[data-scope="project"]');
    if (projectScopeBtn) projectScopeBtn.hidden = t === 'none';
    if (t === 'none' && state.memoryScope === 'project') form.setMemoryScope('global');

    // Source-branch field: in workspace mode swap the single dropdown for one
    // per-project dropdown each defaulting to that project's current branch (HEAD).
    if (t === 'workspace') {
      form.keepWantedFor(state.selectedWorkspaceId);
      // The single dropdown STAYS, disabled, stating what will happen ("current
      // branch (auto)") until a workspace with members replaces it with one
      // picker each — an empty column reads as a broken control, and the field
      // vanishing entirely made the row jump.
      form.showWorkspaceBranchPlaceholder();
      // Config panel: no projectDir → built-in models/efforts; workflow picker still works.
      cfgLoad = form.loadConfig('');
      ensureWorkspaceOptions();
      // The binding scope just changed from a project to a workspace; the project
      // mode branch below re-resolves via onProjectChanged().
      if (state.activePluginSource && state.activePluginSource.multiProfile) {
        form.mountPluginSourcePane(state.activePluginSource);
      }
    } else {
      // Restore the single project-driven dropdown; clear the per-project list.
      if (el.btProjectRow) el.btProjectRow.hidden = false;
      if (el.sourceBranch) el.sourceBranch.disabled = false;
      if (el.wsSourceBranches) { el.wsSourceBranches.classList.add('hidden'); el.wsSourceBranches.innerHTML = ''; }
      // Restore the project-driven branch list + config for the selected project.
      cfgLoad = onProjectChanged();
    }
    form.syncPreviousBranchEverywhere();
    form.paintBranches();
    return cfgLoad;
  }

  // Populate #workspaceSelect from state.workspaces (loading them if empty).
  // Workspaces with any missing member are rendered disabled "+ (incomplete)".
  // Restores LAST_WORKSPACE_KEY when valid.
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
    // The select is filled without a change event: the tag-dimension slots follow the restored workspace.
    if (state.runTarget === 'workspace') { void form.refreshRunTagDims(); void form.runPrFields().refresh(); }
    // A background list refresh (keepMembers) leaves a still-selected workspace's member rows and
    // branch picks alone; only a changed selection repaints them.
    if (keepMembers && state.selectedWorkspaceId && state.selectedWorkspaceId === shown) return;
    form.renderWorkspaceMembers();
    form.renderWorkspaceSourceBranches();
  }

  /** New run's current target as a preset scope ({ kind, ref }), or null before a project is chosen. The same reads
   *  as buildRunBody / runPresetCheck: the workspace select's value, or selectedProjectPath() (there is no state.workspaceId). */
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
        // A person's click asks before it removes attached features; Cancel leaves the segment where it was.
        btn.addEventListener('click', () => { const prev = state.runTarget; void form.guardNewRunScope(() => reapplyPresetAfter(setRunTarget(btn.dataset.target)), () => {}, btn.dataset.target !== prev); });
      });
    }
    if (el.workspaceSelect) {
      let workspacePrev = el.workspaceSelect.value;
      for (const ev of ['focus', 'pointerdown']) el.workspaceSelect.addEventListener(ev, () => { workspacePrev = el.workspaceSelect.value; });
      const onWorkspaceChanged = () => {
        workspacePrev = el.workspaceSelect.value;   // the last APPLIED workspace: what a Cancel restores
        state.selectedWorkspaceId = el.workspaceSelect.value || '';
        form.keepWantedFor(state.selectedWorkspaceId);
        void form.runPrFields().refresh();
        if (state.selectedWorkspaceId) localStorage.setItem(LAST_WORKSPACE_KEY, state.selectedWorkspaceId);
        // D-W1: Human in the loop is per run on a workspace — a new workspace starts it on again. This
        // listener does not re-run renderWorkflowConfig, so repaint the switch here.
        state.wsHumanInLoop = true;
        if (state.runTarget === 'workspace' && capabilitiesOf(state.workflowId).decidesTopology && el.humanInLoop) el.humanInLoop.checked = presetHumanInLoop() ?? true;
        if (checkedHold() && !checkedHold().applying) schedulePresetCheck();   // the check answers for this target
        form.renderWorkspaceMembers();
        form.renderWorkspaceSourceBranches();
        schedulePolicyLine();                   // team policy notes for the new target (design board 8)
        if (state.runTarget === 'workspace') void form.refreshRunTagDims();
        // Same as onProjectChanged: a workspace has its own binding (or inherits
        // one from its members), so the resolved profile can differ.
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
