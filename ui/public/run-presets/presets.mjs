// ui/public/run-presets/presets.mjs — run presets on the New run form: picking one, the check of its target, saving the form as
// one, and Run again, which fills the form from a finished run. A preset changes the form for this run only.
import { failedTitle } from '../action-errors.mjs';
import { icon } from '../icons.mjs';
import { rerunNotes, rerunPrefill } from '../run-rerun.mjs';
import { notify } from '../feedback.mjs';
import { typedSince } from '../modal-guard.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { presetMenuGroups, renderBrokenCard, resetItem, saveDialogError } from '../run-presets-picker.mjs';
import { renderPresetsList } from '../run-presets-view.mjs';
import { presetSavedNote, presetSetupSummary, workflowNamesFrom } from '../run-presets-names.mjs';
import { setupFromBody } from '../../../src/shared/run-presets.mjs';
import { formatTag } from '../../../src/shared/run-tags.mjs';
import { splitByDimensions } from '../../../src/shared/tag-dimensions.mjs';
import { DEFAULT_WORKFLOW_ID } from '../../../src/shared/workflow-capabilities.mjs';
import { toggleMenu } from '../workflows/menu.mjs';
import { fileToBase64, mcpApi, option } from '../page-util.mjs';
import { pendingSaves } from '../pending-saves.mjs';
import { EXTRAS_MAX_BYTES } from '../new-run/task-files.mjs';

// ---- Rerun (docs/runs.md) --------------------------------------------------
// ⋯ › Rerun on an ended run opens the New run form filled from it; nothing is created until the form is started.
// The form holds the earlier run's setup in state.rerun (activeSetup), which reads like a preset's but has no id, no
// chip and nothing to update: submit sends `rerunOf` and the same run-only lane.

/** One attached file of the earlier run as a Blob, or null when it could not be fetched. */
async function fetchRerunFile(pipelineId, name) {
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(pipelineId)}/artifact-raw/extras/${encodeURIComponent(name)}?download=1`);
    return res.ok ? await res.blob() : null;
  } catch { return null; }
}
const presetBasis = (draft) => (draft.workspaceId ? { workspaceId: draft.workspaceId } : { projectDir: draft.projectDir });
const presetChangeError = (r) => notify({ tone: 'err', title: failedTitle(r.status, 'Could not change the preset', 'The preset may not have been changed'), detail: (r.data && r.data.error) || `HTTP ${r.status}` });

export function createPresets({ host: el, deps }) {
  const {
    state, router, loadWorkflowsInto, loadGuardrailsInto, renderWorkflowConfig, paintHiddenSettings, setRunEngine,
    applyBudgetToNewView, selectedProjectPath, setFormMsg, paintRunTagDimsWarn, runPrFields, wantBranches,
    renderMcpRuns, onProjectChanged, setRunTarget, ensureWorkspaceOptions, openNewPipeline, paintSameAsSource,
    listWorkflowsApi, withWorkspaces, promptModal, selectedProjectName, buildRunBody, onLevelChange, confirmModal,
    loadProjects,
  } = deps;

  // ---- Run presets (docs/run-presets.md) --------------------------------
  // A preset fills the New run form for THIS run: picking one enters preset mode, where the Agents rows,
  // loop budgets, human-in-the-loop and the workflow edit state.preset.setup (holdInPreset) instead of the
  // project config, and the submit handler sends the overlay + humanInLoop + presetId lane.

  /** The setup the form holds for this run: the applied preset's, else the rerun's (a rerun has no id and shows no chip).
   *  A rerun with no recorded setup holds none: the form keeps the target's own defaults. */
  function activeSetup() {
    return state.preset || (state.rerun && !state.rerun.unrecorded ? state.rerun : null);
  }

  /** What the target check judges and Start waits on: the active setup, or a rerun whose setup was not recorded (its target still counts). */
  function checkedHold() {
    return state.preset || state.rerun;
  }

  /** The one-line reason Start is disabled by a broken preset (or rerun) reference, or ''. */
  function presetBlockReason() {
    const held = checkedHold();
    return held && held.broken.length ? held.broken[0].message : '';
  }

  /** The held setup's Human in the loop, or null when none sets it. */
  function presetHumanInLoop() {
    const held = activeSetup();
    return held && typeof held.setup.humanInLoop === 'boolean' ? held.setup.humanInLoop : null;
  }

  /**
   * A target change (project, Project/Workspace) in preset mode: once the new target's config load has repainted
   * the pickers, put the preset's workflow, engine and guardrails back, then check the preset for this target.
   */
  let targetByHand = false;   // the person changed the target since the last preset was picked (a hand-off changes it too, but not by way of here)
  async function reapplyPresetAfter(cfgLoad) {
    targetByHand = true;
    const p = activeSetup();
    if (!p && state.rerun) {   // no recorded setup: nothing to put back, only the target is checked again
      const r = state.rerun;
      await cfgLoad;
      if (state.rerun === r && !state.preset) await runPresetCheck();
      return;
    }
    if (!p || p.applying) return;
    p.applying = true;
    try {
      await cfgLoad;
      if (activeSetup() !== p) return;
      state.engineTouched = true;   // the target change reset it; the late project defaults must not swap the engine
      setRunEngine(p.setup.engine || 'claude');
      await loadWorkflowsInto(p.setup.workflowId || DEFAULT_WORKFLOW_ID);
      await loadGuardrailsInto(p.setup.guardrailsId || 'permissive');
      await renderWorkflowConfig(state.workflowId);
    } finally {
      p.applying = false;
    }
    if (activeSetup() !== p) return;
    paintPresetChip();
    await runPresetCheck();
    paintHiddenSettings();
  }

  /** Group labels for pinned presets: "project:key" → project name, "workspace:id" → workspace name. */
  function presetTargetNames() {
    const names = {};
    for (const p of state.projects || []) if (p && p.key) names[`project:${p.key}`] = p.name;
    for (const w of state.workspaces || []) if (w && w.id) names[`workspace:${w.id}`] = w.name;
    return names;
  }

  function paintPresetMenu() {
    const sel = el.presetSelect;
    if (!sel) return;
    sel.replaceChildren(option('', 'No preset'));
    for (const g of presetMenuGroups(state.presets, presetTargetNames())) {
      const og = document.createElement('optgroup');
      og.label = g.label;
      for (const p of g.items) {
        const o = option(p.id, p.name);
        o.title = presetSetupSummary(p.setup, state.presetWorkflowNames).text;
        og.appendChild(o);
      }
      sel.appendChild(og);
    }
    // Settings › Presets is Advanced (docs/ui-levels.md); Simple manages from the ⋯ menu.
    if (levelAtLeast('advanced')) sel.appendChild(option('__manage__', 'Manage presets…'));
    sel.value = state.preset ? state.preset.id : '';
  }

  function paintPresetChip() {
    const chip = el.presetChip;
    const p = state.preset;
    // The chip now only says what is happening (checking, modified); the summary line says what the preset set.
    if (chip) {
      chip.hidden = !(p && (p.applying || p.modified));
      chip.textContent = !p ? '' : p.applying ? `Checking ${p.name}…` : p.modified ? 'Modified' : '';
    }
    if (el.presetUpdate) el.presetUpdate.hidden = !(p && p.modified);
    if (el.presetBtn) {
      el.presetBtn.replaceChildren(p ? p.name : 'Preset', icon(document, 'chevron-down', 12));
      el.presetBtn.classList.toggle('is-on', !!p);
      el.presetBtn.title = p ? `Preset: ${p.name}` : 'Start from a preset';
    }
    if (el.presetClear) el.presetClear.hidden = !p;
    if (el.presetSummary) {
      const stored = p && state.presets.find((x) => x.id === p.id);
      el.presetSummary.hidden = !p;
      el.presetSummary.textContent = p ? `${presetSetupSummary((p.modified || !stored ? p : stored).setup, state.presetWorkflowNames).text} · applies to this run only` : '';
    }
  }

  /** The Preset ▾ menu: the presets (grouped as the old select was, the applied one ticked), the applied preset's own
   *  actions, then Save as preset and (Advanced and up) Manage presets…. */
  function presetMenuItems() {
    const items = [];
    const groups = presetMenuGroups(state.presets, presetTargetNames());
    if (!state.presets.length) items.push({ label: 'No presets yet', disabled: true });
    for (const g of groups) {
      items.push({ header: g.label });
      for (const p of g.items) {
        items.push({ label: p.name, checked: !!state.preset && state.preset.id === p.id,
          title: presetSetupSummary(p.setup, state.presetWorkflowNames).text, onSelect: () => void applyPreset(p.id) });
      }
    }
    const cur = state.preset && state.presets.find((x) => x.id === state.preset.id);
    if (cur) {
      items.push({ sep: true }, { header: cur.name },
        { label: 'Rename…', onSelect: () => void presetMenuAct(renamePreset, cur) },
        { label: 'Delete…', onSelect: () => void presetMenuAct(deletePreset, cur) });
    }
    items.push({ sep: true }, { label: state.preset && state.preset.modified ? 'Save as new…' : 'Save as preset', onSelect: () => void savePresetDialog() });
    if (levelAtLeast('advanced')) items.push({ label: 'Manage presets…', onSelect: () => { location.hash = '#settings/presets'; } });
    return items;
  }

  // A broken item the form has replaced since the check: its reference is no longer what this run uses.
  function presetItemReplaced(item) {
    const s = activeSetup().setup;
    if (item.item === 'guardrails') return state.guardrailsId !== item.ref && state.guardrailSets.some((g) => g.id === state.guardrailsId);
    if (item.item === 'model') {
      const m = s.overlay?.nodes?.[item.ref]?.model;
      return !m || state.models.some((x) => x && String(x.id).toLowerCase() === String(m).toLowerCase());
    }
    if (item.item === 'node') return !s.overlay?.nodes?.[item.ref];
    if (item.item === 'loop') return !s.overlay?.wires?.[item.ref];
    if (item.item === 'workflow') return (s.workflowId || DEFAULT_WORKFLOW_ID) !== item.ref;
    if (item.item === 'engine') return state.engine !== item.ref;
    return false;
  }

  function paintPresetBroken() {
    if (!el.presetBroken) return;
    const held = checkedHold();
    if (!held) { el.presetBroken.replaceChildren(); return; }
    el.presetBroken.replaceChildren(renderBrokenCard(document, held.broken, {
      onReset: (b) => void resetPresetItem(b), canEditScope: levelAtLeast('advanced'),
      ...(state.preset ? {} : { title: 'Something in the earlier run no longer works', scopeHint: 'Pick another project to continue.' }) }));
  }

  /** "Reset to project default": drop the pick, repaint the form from what is left, and check again. */
  async function resetPresetItem(item) {
    const held = activeSetup();
    if (!held) return;
    const next = resetItem(held.setup, item, {
      projectWorkflowId: state.config.activeWorkflowId || DEFAULT_WORKFLOW_ID,
      defaultEngine: state.runDefaults?.engine?.value || 'claude',
    });
    held.setup = next;
    held.modified = true;
    held.applying = true;
    try {
      if (item.item === 'guardrails') await loadGuardrailsInto('permissive');
      else if (item.item === 'engine') setRunEngine(next.engine);
      else if (item.item === 'workflow') await loadWorkflowsInto(next.workflowId);
      else await renderWorkflowConfig(state.workflowId);
    } finally {
      held.applying = false;
    }
    paintPresetChip();
    await runPresetCheck();
    paintHiddenSettings();
  }

  /** Post the pick-time check for the form's target; a modified preset keeps only the items it has not replaced. */
  let checkFailed = '';   // what the form's message says since a check failed
  async function runPresetCheck() {
    const p = checkedHold();
    if (!p) return;
    if (p.modified) { p.broken = p.broken.filter((b) => !presetItemReplaced(b)); paintPresetBroken(); applyBudgetToNewView(); }
    const isRerun = p === state.rerun;
    if (isRerun && !p.runId) return;   // the earlier run is gone (a refused start): nothing left to check it against
    const target = state.runTarget === 'workspace' ? { workspaceId: (el.workspaceSelect && el.workspaceSelect.value) || '' }
      : isRerun && state.runTarget === 'none' ? { noProject: true } : { projectDir: selectedProjectPath() };
    // A rerun that holds none of the earlier run's picks (none recorded, or a preset replaced them): only the target is judged.
    if (isRerun && p.unrecorded) target.targetOnly = true;
    // A rerun checks its own setup against the form's target (the earlier run's id, not a preset's).
    const r = await mcpApi('POST', isRerun ? `/api/pipelines/${encodeURIComponent(p.runId)}/rerun/check` : `/api/presets/${encodeURIComponent(p.id)}/check`, target, { asks: true });
    if (checkedHold() !== p) return;   // another pick (or No preset) since
    if (!r.ok || !Array.isArray(r.data?.broken)) {
      checkFailed = `Could not check the ${p === state.rerun ? 'earlier run' : 'preset'}: ${(r.data && r.data.error) || `HTTP ${r.status}`}`;
      setFormMsg(checkFailed, 'err');
      return;
    }
    if (checkFailed && el.formMsg?.textContent === checkFailed) setFormMsg('');   // it could be checked now; another message stays
    checkFailed = '';
    // The server checks the STORED preset; the form's replacements count too (the start check reads the body).
    p.broken = p.modified ? r.data.broken.filter((b) => !presetItemReplaced(b)) : r.data.broken;
    paintPresetBroken();
    applyBudgetToNewView();
  }

  let presetCheckTimer = null;
  function schedulePresetCheck() {
    clearTimeout(presetCheckTimer);
    presetCheckTimer = setTimeout(() => { presetCheckTimer = null; void runPresetCheck(); }, 300);
  }

  /** A form change the preset stores but no holder owns (guardrails, engine): the preset is modified. */
  function notePresetChange() {
    const held = activeSetup();
    if (!held || held.applying) return;
    held.modified = true;
    paintPresetChip();
    schedulePresetCheck();
  }

  /** The run-tag inputs hold the preset's tags. dirty: the late project defaults (loadRunDefaults) leave them alone. */
  function applyRunTagsFromPreset(tags) {
    const { slots, rest } = splitByDimensions(tags, state.tagDims.dims);
    deps.runTagInput.set(rest, { dirty: true });
    deps.runTagDims.set(Object.entries(slots).map(([key, value]) => formatTag({ key, value })));
    paintRunTagDimsWarn();
  }

  /**
   * The part of a setup that is the form's own fields: engine, workflow, guardrails, Sets opt-outs, mock, Away mark, sync,
   * tags and PR choice, then the Agents rows. The target and its source branches must already be applied. It makes no check:
   * the caller (a preset pick, or a rerun) owns that.
   */
  async function applySetupToForm(s) {
    // onProjectChanged reset engineTouched and started loadRunDefaults un-awaited; touching it here
    // stops that late answer from swapping in the project's default engine.
    state.engineTouched = true;
    setRunEngine(s.engine || 'claude');
    await loadWorkflowsInto(s.workflowId || DEFAULT_WORKFLOW_ID);
    await loadGuardrailsInto(s.guardrailsId || 'permissive');   // keeps a missing set in preset mode
    state.mcpOptOut = [...(s.mcpOptOut || [])];
    renderMcpRuns();
    el.mock.checked = !!s.mock;
    if (el.nightMode) el.nightMode.checked = !!s.nightMode;
    state.sync.autoSync = typeof s.syncBeforeStart === 'boolean' ? s.syncBeforeStart : null;
    if (Array.isArray(s.tags)) applyRunTagsFromPreset(s.tags);
    runPrFields().apply(s.pr);
    applyPresetSwitches();
    await renderWorkflowConfig(state.workflowId);
  }

  let presetPick = 0;   // a preset that waits, for its own save or for the list of projects, gives way to whatever is picked after it
  async function applyPreset(id) {
    const pick = ++presetPick;
    const workspaceThen = state.selectedWorkspaceId;
    targetByHand = false;
    if (saves.has(id)) await saves.settled(id);
    if (!state.projectsLoaded) {   // its project is picked from the list, and a later list would pick the last one used
      try { await deps.bootProjects; } catch { /* not loaded: the list as it is */ }
    }
    if (pick !== presetPick) return;
    const p = state.presets.find((x) => x.id === id);
    if (!p) { leavePresetMode(); return; }
    // The person chose another target while this waited: a preset pinned to its own must not take the form back there.
    if (p.scope.kind !== 'global' && (targetByHand || (workspaceThen && state.selectedWorkspaceId !== workspaceThen))) return;
    state.preset = { id: p.id, name: p.name, scope: p.scope, setup: structuredClone(p.setup), modified: false, applying: true, broken: [] };
    // A preset picked on a rerun form replaces the earlier run's picks; the link (runId) stays, and "No preset" must not bring them back.
    if (state.rerun) Object.assign(state.rerun, { setup: {}, unrecorded: true, broken: [], modified: false });
    if (el.presetSelect) el.presetSelect.value = p.id;
    paintPresetChip();
    const s = state.preset.setup;
    if (p.scope.kind !== 'global') wantBranches();   // its own target: what the form was filled in with before ends here
    try {
      if (p.scope.kind === 'workspace') {
        // Await its config load: that tail repaints the pickers with the OLD ids and would land after ours.
        await setRunTarget('workspace');
        await ensureWorkspaceOptions();
        if (el.workspaceSelect) {
          el.workspaceSelect.value = p.scope.ref;
          el.workspaceSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
        }
        wantBranches({ byKey: s.sourceBranchByKey });
      } else if (p.scope.kind === 'project') {
        setRunTarget('project');
        // /api/projects rows carry `key` (src/core/projects.mjs); applyAskPrefill looks up by path, a preset stores the key.
        const idx = state.projects.findIndex((x) => x && x.key === p.scope.ref);
        if (idx >= 0) el.projectSelect.selectedIndex = idx + 1;   // +1: past the placeholder option
        const configLoad = onProjectChanged();
        wantBranches({ branch: s.sourceBranch });
        await configLoad;
      }
      await applySetupToForm(s);
    } finally {
      if (state.preset && state.preset.id === p.id) state.preset.applying = false;
    }
    paintPresetChip();
    await runPresetCheck();
    paintHiddenSettings();
  }

  /** Settings › Presets' Use and the Chat home chips: New run with the preset applied, then the (empty) prompt focused. */
  async function usePresetOnNewRun(id) {
    location.hash = '#new';
    await applyPreset(id);
    el.prompt.focus();
  }

  let rerunSeq = 0;
  async function rerunRun(pipelineId, label = '') {
    const tok = ++rerunSeq;   // a later Rerun click supersedes this one
    const hash = location.hash;
    const r = await mcpApi('GET', `/api/pipelines/${encodeURIComponent(pipelineId)}/rerun`);
    if (tok !== rerunSeq) return;
    if (!r.ok || !r.data || typeof r.data.prompt !== 'string') {
      notify({ tone: 'err', title: "Couldn't load the earlier run", detail: (r.data && (r.data.message || r.data.error)) || '', key: 'rerun-load' });
      return;
    }
    // Fetched together; the size budget is then spent in the run's own order, as the files were attached.
    const wanted = (r.data.extras || []).filter((e) => e.available);
    const blobs = await Promise.all(wanted.map((e) => fetchRerunFile(pipelineId, e.name)));
    const files = [];
    let room = EXTRAS_MAX_BYTES;
    for (const [i, e] of wanted.entries()) {
      const blob = blobs[i];
      if (!blob || blob.size > room) { files.push({ name: e.name }); continue; }
      room -= blob.size;
      files.push({ name: e.name, dataBase64: await fileToBase64(blob) });
    }
    if (tok !== rerunSeq || location.hash !== hash) return;   // superseded, or the person went elsewhere meanwhile
    // A preset applied earlier, or one that still waits, must not leak its presetId into this run.
    presetPick += 1;
    if (state.preset) leavePresetMode();
    openNewPipeline(rerunPrefill({ ...r.data, runId: pipelineId, label }, files));
  }

  function paintRerunNotes(lines) {
    if (!el.rerunNotes) return;
    el.rerunNotes.replaceChildren(...lines.map((l) => Object.assign(document.createElement('div'), { textContent: l })));
    el.rerunNotes.hidden = !lines.length;
  }

  /** The tail of applyAskPrefill for a rerun: hold the earlier run's setup, put it on the form, show what needs attention. */
  async function applyRerun(r, visit) {
    // Left while the prefill loaded (showView's clearRerun ran before there was a hold): this visit holds no rerun.
    if (visit !== router.newFormVisit || router.currentShownView !== 'new') return;
    const held = { runId: r.runId, label: r.label, setup: structuredClone(r.setup || {}), unrecorded: !r.setup, broken: [...r.broken], modified: false, applying: true };
    state.rerun = held;
    try {
      // A chat card's models are a hold with no run id over a form its prefill already filled: the setup names only
      // the models, so laying it over the form would reset the card's engine, workflow, guardrails and PR choice.
      if (r.setup && r.runId) await applySetupToForm(held.setup);
      else if (r.setup) await renderWorkflowConfig(state.workflowId);
    } finally {
      held.applying = false;
    }
    if (state.rerun !== held) return;   // the form was left meanwhile
    paintPresetBroken();
    paintRerunNotes(rerunNotes({ missing: r.missing, extrasLost: r.extrasLost, setupMissing: !r.setup, restored: r.restored, lost: r.lost }));
    applyBudgetToNewView();
    paintHiddenSettings();
  }

  /** The form is no longer a rerun (left, or started): a plain New run sends no rerunOf and holds no rerun picks. */
  function clearRerun() {
    if (!state.rerun) return;
    state.rerun = null;
    paintPresetBroken();
    paintRerunNotes([]);
    applyBudgetToNewView();
    void renderWorkflowConfig(state.workflowId);
    paintHiddenSettings();
  }

  /** "Run on the source branch" follows the applied preset, again after each start (clearTask unchecks it). */
  function applyPresetSwitches() {
    if (!state.preset || !el.sameAsSource) return;
    const want = !!state.preset.setup.sameAsSource;
    if (el.sameAsSource.checked !== want) { el.sameAsSource.checked = want; paintSameAsSource(); }
  }

  function leavePresetMode() {
    presetPick += 1;   // one that still waits is off too
    state.preset = null;
    runPrFields().apply(null);
    if (el.presetSelect) el.presetSelect.value = '';
    paintPresetChip();
    paintPresetBroken();
    applyBudgetToNewView();
    renderWorkflowConfig(state.workflowId);
    loadGuardrailsInto(state.guardrailsId);
    paintHiddenSettings();
  }

  async function loadPresets() {
    // The workflow names come with the list: the menu, Settings and the Chat home name a preset's workflow from them.
    const [r, wfs] = await Promise.all([mcpApi('GET', '/api/presets'), listWorkflowsApi()]);
    state.presets = r.ok && Array.isArray(r.data?.presets) ? r.data.presets : [];
    state.presetWorkflowNames = workflowNamesFrom(wfs);
    // A pinned preset's group label (and Settings' "Workspace gone") reads state.workspaces, which a page load leaves
    // empty until a target switch: load it first. The boot project list repaints the menu itself (loadProjects).
    if (state.presets.some((p) => p.scope?.kind === 'workspace')) await withWorkspaces();
    paintPresetMenu();
    return state.presets;
  }

  /** The setup the form holds now: buildRunBody's choices, plus the applied preset's overlay and human-in-the-loop. */
  function presetSetupFromForm(draft, scopeKind) {
    return {
      ...setupFromBody(draft, { scope: scopeKind }),
      ...(activeSetup() ? { overlay: activeSetup().setup.overlay, humanInLoop: activeSetup().setup.humanInLoop } : {}),
    };
  }

  /** Save current setup… (or Save as new…): a loop over promptModal that reopens with the error under Name. */
  async function savePresetDialog() {
    const draft = buildRunBody();
    const ws = draft.workspaceId ? state.workspaces.find((w) => w && w.id === draft.workspaceId) : null;
    const scopeOptions = [{ value: 'global', text: 'Any project' }];
    if (ws) scopeOptions.push({ value: 'workspace', text: `Only workspace ${ws.name}` });
    else if (draft.projectDir) scopeOptions.push({ value: 'project', text: `Only ${selectedProjectName()}` });
    // Name the workflow, and say when it is the project's default (picking a project can switch to it).
    const isDefault = !!draft.projectDir && draft.workflowId === state.config?.activeWorkflowId;
    const SAVED = presetSavedNote(setupFromBody(draft), workflowNamesFrom(await listWorkflowsApi()), { projectDefault: isDefault });
    let name = '';
    let scope = 'global';
    let error = '';
    for (;;) {
      const v = await promptModal({
        title: 'Save as a run preset', confirmLabel: 'Save preset',
        fields: [
          { id: 'name', label: 'Name', value: name, required: true, ...(error ? { hint: error } : {}) },
          { id: 'scope', label: 'Scope', value: scope, options: scopeOptions, hint: SAVED },
        ],
      });
      if (!v) return;
      name = v.name || '';
      scope = v.scope || 'global';
      error = saveDialogError(name, state.presets.map((p) => p.name));
      if (error) continue;
      const scopeBody = scope === 'project' ? { kind: 'project', projectDir: draft.projectDir }
        : scope === 'workspace' ? { kind: 'workspace', workspaceId: draft.workspaceId } : { kind: 'global' };
      const typed = typedSince(document);
      const r = await mcpApi('POST', '/api/presets', { name, scope: scopeBody, setup: presetSetupFromForm(draft, scopeBody.kind), basis: presetBasis(draft) });
      if (!r.ok) {
        error = r.status === 409 ? 'A preset with this name already exists' : (r.data && r.data.error) || `HTTP ${r.status}`;
        if (!typed()) continue;
        notify({ tone: 'err', title: failedTitle(r.status, 'Could not save the preset', 'The preset may not have been saved'), detail: error });
        return;   // another dialog is open by now: asking again would replace what is typed there
      }
      state.presets = [...state.presets, r.data.preset];
      paintPresetMenu();
      await applyPreset(r.data.preset.id);
      return;
    }
  }

  const saves = pendingSaves();
  /** One PUT of a preset; the list holds its answer at once, so what is opened next starts from it. */
  const putPreset = (id, body) => saves.save(id, async () => {
    const r = await mcpApi('PUT', `/api/presets/${encodeURIComponent(id)}`, body);
    if (r.ok && r.data?.preset) state.presets = state.presets.map((x) => (x.id === id ? { ...x, ...r.data.preset } : x));
    return r;
  });
  /** The preset as last saved: a row painted before that save still holds the old one. */
  const latest = async (p) => { await saves.settled(p.id); return state.presets.find((x) => x.id === p.id) || p; };

  /** Update preset: PUT the form's setup over the applied preset and leave it clean. */
  async function updateAppliedPreset() {
    const p = state.preset;
    if (!p) return;
    const draft = buildRunBody();
    p.modified = false;   // a change from here on is not in this request, and marks it again
    const r = await putPreset(p.id, { setup: presetSetupFromForm(draft, p.scope.kind), basis: presetBasis(draft) });
    if (!r.ok) { p.modified = true; setFormMsg(`${failedTitle(r.status, 'Could not update the preset', 'The preset may not have been updated')}: ${(r.data && r.data.error) || `HTTP ${r.status}`}`, 'err'); return; }
    if (state.preset === p && !p.modified) p.setup = structuredClone(r.data.preset.setup);
    paintPresetChip();
    await runPresetCheck();
  }
  /** New run's ⋯ (Rename, Delete): the Settings tab's own actions, then the menu repainted; focus back on the row. */
  async function presetMenuAct(act, p) {
    const r = await act(p);
    if (r === undefined) return;
    if (r && !r.ok) presetChangeError(r);
    if (r && r.ok) await loadPresets();
    // The closing modal releases focus only at the next frame (Chromium): move it after that, back onto the Preset button.
    await new Promise((res) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => res()) : setTimeout(res, 0)));
    el.presetBtn?.focus();
  }

  /** Rename (Settings › Presets and New run's Preset menu): the prompt, then PUT. The response, null on cancel, undefined when it never showed. */
  async function renamePreset(row) {
    const typed = typedSince(document);
    const p = await latest(row);
    if (typed()) return undefined;   // another dialog holds text by now: this one stays away
    const v = await promptModal({ title: 'Rename preset', fields: [{ id: 'name', label: 'Name', value: p.name, required: true }] });
    if (!v) return null;
    const r = await putPreset(p.id, { name: v.name });
    if (r.ok && state.preset && state.preset.id === p.id) { state.preset.name = r.data?.preset?.name || v.name.trim(); paintPresetChip(); }
    return r;
  }
  /** Delete (Settings › Presets and New run's ⋯): the danger confirm, then DELETE. The response, or null on cancel. */
  async function deletePreset(p) {
    const ok = await confirmModal({ title: 'Delete preset', message: `Delete the preset “${p.name}”? Runs it started are not affected.`, confirmLabel: 'Delete preset', danger: true });
    if (!ok) return null;
    const r = await mcpApi('DELETE', `/api/presets/${encodeURIComponent(p.id)}`);
    if (r.ok && state.preset && state.preset.id === p.id) leavePresetMode();
    return r;
  }

  // Settings › Presets (run-presets-view.mjs): Use / Rename / Duplicate / Edit scope / Delete.
  async function loadPresetsView() {
    const host = document.getElementById('presets-list');
    if (!host) return;
    if (!(state.projects || []).length) await loadProjects();
    await withWorkspaces();   // Edit scope offers every workspace
    await loadPresets();
    const names = presetTargetNames();
    const after = async (r) => { if (!r.ok) presetChangeError(r); await loadPresetsView(); };
    host.replaceChildren(renderPresetsList(document, state.presets, {
      names, workflowNames: state.presetWorkflowNames,
      onUse: (p) => void usePresetOnNewRun(p.id),
      onRename: async (p) => { const r = await renamePreset(p); if (r) await after(r); },
      onDuplicate: async (p) => after(await mcpApi('POST', `/api/presets/${encodeURIComponent(p.id)}/duplicate`, {})),
      onEditScope: async (row) => {
        const typed = typedSince(document);
        const p = await latest(row);
        if (typed()) return;
        const options = [{ value: 'global', text: 'Any project' },
          ...(state.projects || []).filter((x) => x && x.key).map((x) => ({ value: `project:${x.key}`, text: `Only ${x.name}`, group: 'Project' })),
          ...(state.workspaces || []).filter((w) => w && w.id).map((w) => ({ value: `workspace:${w.id}`, text: `Only workspace ${w.name}`, group: 'Workspace' }))];
        const cur = p.scope.kind === 'global' ? 'global' : `${p.scope.kind}:${p.scope.ref}`;
        const v = await promptModal({ title: 'Edit scope', fields: [{ id: 'scope', label: 'Scope', value: cur, options }] });
        if (!v) return;
        const [kind, ref] = v.scope === 'global' ? ['global', ''] : [v.scope.slice(0, v.scope.indexOf(':')), v.scope.slice(v.scope.indexOf(':') + 1)];
        const proj = kind === 'project' ? state.projects.find((x) => x && x.key === ref) : null;
        const scope = kind === 'project' ? { kind, projectDir: proj ? proj.path : '' } : kind === 'workspace' ? { kind, workspaceId: ref } : { kind: 'global' };
        await after(await putPreset(p.id, { scope }));
      },
      onDelete: async (p) => { const r = await deletePreset(p); if (r) await after(r); },
    }));
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    if (el.presetSelect) {
      el.presetSelect.addEventListener('change', () => {
        const v = el.presetSelect.value;
        if (v === '__manage__') { el.presetSelect.value = state.preset ? state.preset.id : ''; location.hash = '#settings/presets'; return; }
        if (!v) { leavePresetMode(); return; }
        void applyPreset(v);
      });
    }
    if (el.presetBtn) {
      el.presetBtn.addEventListener('click', () => {
        toggleMenu({ doc: document, anchor: el.presetBtn, align: 'end', label: 'Presets', items: presetMenuItems() });
      });
    }
    if (el.presetClear) {
      el.presetClear.replaceChildren(icon(document, 'x', 14));
      el.presetClear.addEventListener('click', () => { leavePresetMode(); el.presetBtn?.focus(); });
    }
    onLevelChange(() => { paintPresetMenu(); paintPresetBroken(); });   // "Manage presets…" and the scope hint follow the level
    el.presetUpdate?.addEventListener('click', () => void updateAppliedPreset());
  }

  return {
    activeSetup, checkedHold, presetBlockReason, presetHumanInLoop, reapplyPresetAfter, presetTargetNames,
    paintPresetMenu, paintPresetChip, paintPresetBroken, schedulePresetCheck, notePresetChange,
    applyRunTagsFromPreset, applyPreset, usePresetOnNewRun, rerunRun, applyRerun, clearRerun, applyPresetSwitches,
    loadPresets, loadPresetsView, wire,
  };
}
