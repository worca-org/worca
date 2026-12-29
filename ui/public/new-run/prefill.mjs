import { addedExtrasName, extrasUploadName } from '../../../src/shared/extras-names.mjs';
import { isScanSize } from '../../../src/shared/hindsight.mjs';
import { capabilitiesOf, goneWorkflowText } from '../../../src/shared/workflow-capabilities.mjs';
import { flagOn } from '../flags.mjs';

export function createPrefill({ host: el, deps, form }) {
  const {
    state, showView, router, applyRerun, refreshMentionHighlights, notePresetChange, applyRunTagsFromPreset, applyPreset, loadPresets,
  } = deps;

  let newPipelinePrefill = null;

  const typed = new Set();
  el.form.addEventListener('input', (e) => typed.add(e.target));
  const put = (field, text) => { if (!typed.has(field) || !field.value) field.value = text; };

  function openNewPipeline(prefill) {
    newPipelinePrefill = prefill || null;
    state.askLink = null;
    if (prefill?.tags?.length) form.runTagInput.set(prefill.tags, { dirty: true });
    if (location.hash.slice(1) === 'new') showView('new');
    else location.hash = 'new';
  }

  async function applyAskPrefill() {
    if (!newPipelinePrefill) return;
    typed.clear();
    const visit = router.newFormVisit;
    if (!state.projectsLoaded) {
      try { await deps.bootProjects; } catch {}
      if (visit !== router.newFormVisit) return;
    }
    const p = newPipelinePrefill;
    if (!p) return;
    newPipelinePrefill = null;
    state.askLink = p.askLink && typeof p.askLink.threadId === 'string' && typeof p.askLink.cardId === 'string'
      ? { threadId: p.askLink.threadId, cardId: p.askLink.cardId } : null;
    state.pinWorkflowId = p.pinWorkflow ? p.workflowId : null;
    form.wantBranches();
    const targetLoad = form.setRunTarget(p.target === 'workspace' ? 'workspace' : p.target === 'none' ? 'none' : 'project');
    if (p.engine) { state.engineTouched = true; form.setRunEngine(p.engine); }
    const hasPlan = !!(p.plan || p.planShow);
    const src = hasPlan ? 'plan' : typeof p.promptMarkdown === 'string' ? 'markdown' : 'prompt';
    state.activePluginSource = null;
    el.sourceRadios.forEach((r) => { r.checked = r.value === src; });
    document.querySelectorAll('#source-seg button[data-src]').forEach((b) => {
      b.classList.toggle('on', b.dataset.src === src);
      b.setAttribute('aria-pressed', String(b.dataset.src === src));
    });
    document.querySelectorAll('#source-seg button[data-plugin-src]').forEach((b) => {
      b.classList.remove('on');
      b.setAttribute('aria-pressed', 'false');
    });
    form.syncSourceToggle();
    if (p.target === 'workspace') {
      await form.ensureWorkspaceOptions();
      if (p.workspaceId && el.workspaceSelect) {
        el.workspaceSelect.value = p.workspaceId;
        el.workspaceSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
      }
      form.wantBranches({ branch: p.sourceBranch, byKey: p.sourceBranchByKey });
      await targetLoad;
    } else if (p.target === 'none') {
      await form.onProjectChanged();
    } else if (p.projectDir || p.rerun) {
      const idx = p.projectDir ? state.projects.findIndex((x) => x && x.path === p.projectDir) : -1;
      if (idx >= 0) el.projectSelect.selectedIndex = idx + 1;
      else if (p.rerun) el.projectSelect.selectedIndex = 0;
      const configLoad = form.onProjectChanged();
      form.wantBranches({ branch: p.sourceBranch });
      await configLoad;
    } else {
      if (p.sourceBranch) form.wantBranches({ branch: p.sourceBranch });
      if (p.pinWorkflow) await targetLoad;
    }
    if (p.execEnv) { state.execEnvTouched = true; form.setRunExecEnv(p.execEnv); }
    if (p.engine) { state.engineTouched = true; form.setRunEngine(p.engine); }
    const scans = capabilitiesOf(p.workflowId).scansRuns;
    put(el.prompt, src === 'prompt' && !scans ? (p.prompt || '') : '');
    if (el.promptMarkdown && src === 'markdown') put(el.promptMarkdown, p.promptMarkdown);
    form.planPane.set(hasPlan ? p.plan || null : null, hasPlan && p.planShow ? p.planShow : {});
    put(form.planRequestEl, hasPlan ? (p.prompt || '') : '');
    refreshMentionHighlights();
    const titleInput = document.getElementById('title');
    if (titleInput) put(titleInput, scans ? '' : p.title || '');
    form.extrasFiles = [];
    form.renderExtrasPills();
    if (Array.isArray(p.extras) && p.extras.length) {
      const toBytes = (b64) => Uint8Array.from(window.atob(String(b64 || '')), (c) => c.charCodeAt(0));
      const held = [];
      for (const e of p.extras.filter((x) => x && x.name)) {
        const file = new window.File([toBytes(e.dataBase64)], String(e.name));
        held.push({ file, name: addedExtrasName(held.map((h) => h.name), extrasUploadName(file.name, held.length)) });
      }
      form.extrasFiles = held;
      form.renderExtrasPills();
    }
    await form.loadWorkflowsInto(p.workflowId);
    await form.loadGuardrailsInto(p.guardrailsId);
    if (el.advancedConfig) el.advancedConfig.open = true;
    if (el.sameAsSource && el.sameAsSource.checked) { el.sameAsSource.checked = false; form.paintSameAsSource(); }
    if (el.featureBranch) put(el.featureBranch, p.featureBranch || '');
    form.smartNaming?.reset({ keep: true });
    if (p.sameAsSource && el.sameAsSource) { el.sameAsSource.checked = true; form.paintSameAsSource(); }
    await applyCardSettings(p, visit);
    if (p.rerun) await applyRerun(p.rerun, visit);
    if (visit !== router.newFormVisit) return;
    if (isScanSize(p.scanRuns)) form.pickScanRuns(p.scanRuns);
    const gone = p.rerun ? null : goneWorkflowText(p.workflowId);
    if (gone) form.setFormMsg(gone, 'warn');
  }

  async function applyPicksOverPreset(c, visit) {
    const s = (state.preset && state.preset.setup) || {};
    let differs = false;
    if (c.workflowId && c.workflowId !== state.workflowId) { differs = true; await form.loadWorkflowsInto(c.workflowId); }
    if (visit !== router.newFormVisit) return;
    if (c.guardrailsId && el.guardrailsSelect && el.guardrailsSelect.value !== c.guardrailsId) {
      differs = true;
      await form.loadGuardrailsInto(c.guardrailsId);
    }
    if (visit !== router.newFormVisit) return;
    if (c.engine && c.engine !== state.engine) { differs = true; state.engineTouched = true; form.setRunEngine(c.engine); }
    if (c.execEnv && c.execEnv !== state.execEnv) { differs = true; state.execEnvTouched = true; form.setRunExecEnv(c.execEnv); }
    if (Array.isArray(c.tags) && JSON.stringify(c.tags) !== JSON.stringify(s.tags || [])) { differs = true; applyRunTagsFromPreset(c.tags); }
    if (state.runTarget === 'workspace') {
      const byKey = c.sourceBranch ? c.sourceBranchByKey : { ...s.sourceBranchByKey, ...c.sourceBranchByKey };
      const other = (sel) => { const want = c.sourceBranchByKey?.[sel.dataset.projectKey] || c.sourceBranch; return want && sel.value !== want; };
      if ([...(el.wsSourceBranches?.querySelectorAll('select.ws-src-select') ?? [])].some(other)) {
        differs = true;
        form.wantBranches({ branch: c.sourceBranch, byKey });
      }
    } else if (c.sourceBranch && el.sourceBranch && el.sourceBranch.value !== c.sourceBranch) {
      differs = true;
      form.wantBranches({ branch: c.sourceBranch });
    }
    if (c.sameAsSource && el.sameAsSource && !el.sameAsSource.checked) { el.sameAsSource.checked = true; form.paintSameAsSource(); }
    else if (c.featureBranch && el.featureBranch) put(el.featureBranch, c.featureBranch);
    if (differs) notePresetChange();
  }

  async function applyCardSettings(p, visit) {
    const card = !!state.askLink;
    if (p.presetId) {
      if (!state.presets.some((x) => x && x.id === p.presetId)) await loadPresets();
      if (visit !== router.newFormVisit || router.currentShownView !== 'new') return;
      await applyPreset(p.presetId);
      if (visit !== router.newFormVisit || router.currentShownView !== 'new') return;
      await applyPicksOverPreset(p.overPreset || {}, visit);
      if (visit !== router.newFormVisit || router.currentShownView !== 'new') return;
    }
    if (p.pr && typeof p.pr === 'object') form.runPrFields().apply(p.pr);
    else if (card && !state.preset) form.runPrFields().apply(null);
    if (p.schedule || card) {
      const { sourceFromPrevious: chains, ...pick } = p.schedule || {};
      form.setPendingSchedule(p.schedule ? pick : null);
      if (pick.after && !chains) {
        if (state.runTarget === 'workspace' && el.wsSourcePrevious) el.wsSourcePrevious.dataset.off = '1';
        else if (p.sourceBranch) form.wantBranches({ branch: p.sourceBranch });
        form.syncPreviousBranchEverywhere();
      }
    }
    const reqs = Array.isArray(p.requirements) ? p.requirements.filter((r) => r && Number.isInteger(r.seq)) : [];
    if (reqs.length && flagOn('requirements')) {
      form.newRunAttachStore.replace({ items: reqs.map((r) => ({ seq: r.seq })), scope: form.newRunAttachStore.get().scope });
      form.restoreNewRunAttach();
    }
  }

  return {
    get newPipelinePrefill() { return newPipelinePrefill; }, set newPipelinePrefill(v) { newPipelinePrefill = v; }, openNewPipeline,
    applyAskPrefill,
  };
}
