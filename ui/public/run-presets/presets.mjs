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

  // Why: Held here, an unrecorded rerun would replace the project's engine, workflow and guardrails.
  function activeSetup() {
    return state.preset || (state.rerun && !state.rerun.unrecorded ? state.rerun : null);
  }

  function checkedHold() {
    return state.preset || state.rerun;
  }

  function presetBlockReason() {
    const held = checkedHold();
    return held && held.broken.length ? held.broken[0].message : '';
  }

  function presetHumanInLoop() {
    const held = activeSetup();
    return held && typeof held.setup.humanInLoop === 'boolean' ? held.setup.humanInLoop : null;
  }

  let targetByHand = false;
  async function reapplyPresetAfter(cfgLoad) {
    targetByHand = true;
    const p = activeSetup();
    if (!p && state.rerun) {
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
      // Why: The target change reset this flag: without it, the project's late defaults swap the preset's engine.
      state.engineTouched = true;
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
    if (levelAtLeast('advanced')) sel.appendChild(option('__manage__', 'Manage presets…'));
    sel.value = state.preset ? state.preset.id : '';
  }

  function paintPresetChip() {
    const chip = el.presetChip;
    const p = state.preset;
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

  let checkFailed = '';
  async function runPresetCheck() {
    const p = checkedHold();
    if (!p) return;
    if (p.modified) { p.broken = p.broken.filter((b) => !presetItemReplaced(b)); paintPresetBroken(); applyBudgetToNewView(); }
    const isRerun = p === state.rerun;
    if (isRerun && !p.runId) return;
    const target = state.runTarget === 'workspace' ? { workspaceId: (el.workspaceSelect && el.workspaceSelect.value) || '' }
      : isRerun && state.runTarget === 'none' ? { noProject: true } : { projectDir: selectedProjectPath() };
    if (isRerun && p.unrecorded) target.targetOnly = true;
    const r = await mcpApi('POST', isRerun ? `/api/pipelines/${encodeURIComponent(p.runId)}/rerun/check` : `/api/presets/${encodeURIComponent(p.id)}/check`, target, { asks: true });
    if (checkedHold() !== p) return;
    if (!r.ok || !Array.isArray(r.data?.broken)) {
      checkFailed = `Could not check the ${p === state.rerun ? 'earlier run' : 'preset'}: ${(r.data && r.data.error) || `HTTP ${r.status}`}`;
      setFormMsg(checkFailed, 'err');
      return;
    }
    if (checkFailed && el.formMsg?.textContent === checkFailed) setFormMsg('');
    checkFailed = '';
    // Why: The server checks the stored preset: unfiltered, an item the form has replaced still blocks Start.
    p.broken = p.modified ? r.data.broken.filter((b) => !presetItemReplaced(b)) : r.data.broken;
    paintPresetBroken();
    applyBudgetToNewView();
  }

  let presetCheckTimer = null;
  function schedulePresetCheck() {
    clearTimeout(presetCheckTimer);
    presetCheckTimer = setTimeout(() => { presetCheckTimer = null; void runPresetCheck(); }, 300);
  }

  function notePresetChange() {
    const held = activeSetup();
    if (!held || held.applying) return;
    held.modified = true;
    paintPresetChip();
    schedulePresetCheck();
  }

  function applyRunTagsFromPreset(tags) {
    const { slots, rest } = splitByDimensions(tags, state.tagDims.dims);
    deps.runTagInput.set(rest, { dirty: true });
    deps.runTagDims.set(Object.entries(slots).map(([key, value]) => formatTag({ key, value })));
    paintRunTagDimsWarn();
  }

  async function applySetupToForm(s) {
    state.engineTouched = true;
    setRunEngine(s.engine || 'claude');
    await loadWorkflowsInto(s.workflowId || DEFAULT_WORKFLOW_ID);
    await loadGuardrailsInto(s.guardrailsId || 'permissive');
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

  let presetPick = 0;
  async function applyPreset(id) {
    const pick = ++presetPick;
    const workspaceThen = state.selectedWorkspaceId;
    targetByHand = false;
    if (saves.has(id)) await saves.settled(id);
    if (!state.projectsLoaded) {
      try { await deps.bootProjects; } catch {}
    }
    if (pick !== presetPick) return;
    const p = state.presets.find((x) => x.id === id);
    if (!p) { leavePresetMode(); return; }
    if (p.scope.kind !== 'global' && (targetByHand || (workspaceThen && state.selectedWorkspaceId !== workspaceThen))) return;
    state.preset = { id: p.id, name: p.name, scope: p.scope, setup: structuredClone(p.setup), modified: false, applying: true, broken: [] };
    if (state.rerun) Object.assign(state.rerun, { setup: {}, unrecorded: true, broken: [], modified: false });
    if (el.presetSelect) el.presetSelect.value = p.id;
    paintPresetChip();
    const s = state.preset.setup;
    if (p.scope.kind !== 'global') wantBranches();
    try {
      if (p.scope.kind === 'workspace') {
        await setRunTarget('workspace');
        await ensureWorkspaceOptions();
        if (el.workspaceSelect) {
          el.workspaceSelect.value = p.scope.ref;
          el.workspaceSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
        }
        wantBranches({ byKey: s.sourceBranchByKey });
      } else if (p.scope.kind === 'project') {
        setRunTarget('project');
        const idx = state.projects.findIndex((x) => x && x.key === p.scope.ref);
        if (idx >= 0) el.projectSelect.selectedIndex = idx + 1;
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

  async function usePresetOnNewRun(id) {
    location.hash = '#new';
    await applyPreset(id);
    el.prompt.focus();
  }

  let rerunSeq = 0;
  async function rerunRun(pipelineId, label = '') {
    const tok = ++rerunSeq;
    const hash = location.hash;
    const r = await mcpApi('GET', `/api/pipelines/${encodeURIComponent(pipelineId)}/rerun`);
    if (tok !== rerunSeq) return;
    if (!r.ok || !r.data || typeof r.data.prompt !== 'string') {
      notify({ tone: 'err', title: "Couldn't load the earlier run", detail: (r.data && (r.data.message || r.data.error)) || '', key: 'rerun-load' });
      return;
    }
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
    if (tok !== rerunSeq || location.hash !== hash) return;
    presetPick += 1;
    if (state.preset) leavePresetMode();
    openNewPipeline(rerunPrefill({ ...r.data, runId: pipelineId, label }, files));
  }

  function paintRerunNotes(lines) {
    if (!el.rerunNotes) return;
    el.rerunNotes.replaceChildren(...lines.map((l) => Object.assign(document.createElement('div'), { textContent: l })));
    el.rerunNotes.hidden = !lines.length;
  }

  async function applyRerun(r, visit) {
    if (visit !== router.newFormVisit || router.currentShownView !== 'new') return;
    const held = { runId: r.runId, label: r.label, setup: structuredClone(r.setup || {}), unrecorded: !r.setup, broken: [...r.broken], modified: false, applying: true };
    state.rerun = held;
    try {
      if (r.setup && r.runId) await applySetupToForm(held.setup);
      else if (r.setup) await renderWorkflowConfig(state.workflowId);
    } finally {
      held.applying = false;
    }
    if (state.rerun !== held) return;
    paintPresetBroken();
    paintRerunNotes(rerunNotes({ missing: r.missing, extrasLost: r.extrasLost, setupMissing: !r.setup, restored: r.restored, lost: r.lost }));
    applyBudgetToNewView();
    paintHiddenSettings();
  }

  function clearRerun() {
    if (!state.rerun) return;
    state.rerun = null;
    paintPresetBroken();
    paintRerunNotes([]);
    applyBudgetToNewView();
    void renderWorkflowConfig(state.workflowId);
    paintHiddenSettings();
  }

  function applyPresetSwitches() {
    if (!state.preset || !el.sameAsSource) return;
    const want = !!state.preset.setup.sameAsSource;
    if (el.sameAsSource.checked !== want) { el.sameAsSource.checked = want; paintSameAsSource(); }
  }

  function leavePresetMode() {
    presetPick += 1;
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
    const [r, wfs] = await Promise.all([mcpApi('GET', '/api/presets'), listWorkflowsApi()]);
    state.presets = r.ok && Array.isArray(r.data?.presets) ? r.data.presets : [];
    state.presetWorkflowNames = workflowNamesFrom(wfs);
    if (state.presets.some((p) => p.scope?.kind === 'workspace')) await withWorkspaces();
    paintPresetMenu();
    return state.presets;
  }

  function presetSetupFromForm(draft, scopeKind) {
    return {
      ...setupFromBody(draft, { scope: scopeKind }),
      ...(activeSetup() ? { overlay: activeSetup().setup.overlay, humanInLoop: activeSetup().setup.humanInLoop } : {}),
    };
  }

  async function savePresetDialog() {
    const draft = buildRunBody();
    const ws = draft.workspaceId ? state.workspaces.find((w) => w && w.id === draft.workspaceId) : null;
    const scopeOptions = [{ value: 'global', text: 'Any project' }];
    if (ws) scopeOptions.push({ value: 'workspace', text: `Only workspace ${ws.name}` });
    else if (draft.projectDir) scopeOptions.push({ value: 'project', text: `Only ${selectedProjectName()}` });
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
        return;
      }
      state.presets = [...state.presets, r.data.preset];
      paintPresetMenu();
      await applyPreset(r.data.preset.id);
      return;
    }
  }

  const saves = pendingSaves();
  const putPreset = (id, body) => saves.save(id, async () => {
    const r = await mcpApi('PUT', `/api/presets/${encodeURIComponent(id)}`, body);
    if (r.ok && r.data?.preset) state.presets = state.presets.map((x) => (x.id === id ? { ...x, ...r.data.preset } : x));
    return r;
  });
  const latest = async (p) => { await saves.settled(p.id); return state.presets.find((x) => x.id === p.id) || p; };

  async function updateAppliedPreset() {
    const p = state.preset;
    if (!p) return;
    const draft = buildRunBody();
    p.modified = false;
    const r = await putPreset(p.id, { setup: presetSetupFromForm(draft, p.scope.kind), basis: presetBasis(draft) });
    if (!r.ok) { p.modified = true; setFormMsg(`${failedTitle(r.status, 'Could not update the preset', 'The preset may not have been updated')}: ${(r.data && r.data.error) || `HTTP ${r.status}`}`, 'err'); return; }
    if (state.preset === p && !p.modified) p.setup = structuredClone(r.data.preset.setup);
    paintPresetChip();
    await runPresetCheck();
  }
  async function presetMenuAct(act, p) {
    const r = await act(p);
    if (r === undefined) return;
    if (r && !r.ok) presetChangeError(r);
    if (r && r.ok) await loadPresets();
    await new Promise((res) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => res()) : setTimeout(res, 0)));
    el.presetBtn?.focus();
  }

  async function renamePreset(row) {
    const typed = typedSince(document);
    const p = await latest(row);
    if (typed()) return undefined;
    const v = await promptModal({ title: 'Rename preset', fields: [{ id: 'name', label: 'Name', value: p.name, required: true }] });
    if (!v) return null;
    const r = await putPreset(p.id, { name: v.name });
    if (r.ok && state.preset && state.preset.id === p.id) { state.preset.name = r.data?.preset?.name || v.name.trim(); paintPresetChip(); }
    return r;
  }
  async function deletePreset(p) {
    const ok = await confirmModal({ title: 'Delete preset', message: `Delete the preset “${p.name}”? Runs it started are not affected.`, confirmLabel: 'Delete preset', danger: true });
    if (!ok) return null;
    const r = await mcpApi('DELETE', `/api/presets/${encodeURIComponent(p.id)}`);
    if (r.ok && state.preset && state.preset.id === p.id) leavePresetMode();
    return r;
  }

  async function loadPresetsView() {
    const host = document.getElementById('presets-list');
    if (!host) return;
    if (!(state.projects || []).length) await loadProjects();
    await withWorkspaces();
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
    onLevelChange(() => { paintPresetMenu(); paintPresetBroken(); });
    el.presetUpdate?.addEventListener('click', () => void updateAppliedPreset());
  }

  return {
    activeSetup, checkedHold, presetBlockReason, presetHumanInLoop, reapplyPresetAfter, presetTargetNames,
    paintPresetMenu, paintPresetChip, paintPresetBroken, schedulePresetCheck, notePresetChange,
    applyRunTagsFromPreset, applyPreset, usePresetOnNewRun, rerunRun, applyRerun, clearRerun, applyPresetSwitches,
    loadPresets, loadPresetsView, wire,
  };
}
