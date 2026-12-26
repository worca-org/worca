// ui/public/new-run/prefill.mjs — the New run form opened filled in: from a chat card, a plan, a run again or one workflow. The
// hand-off is kept until the form is on screen and is used once.
import { addedExtrasName, extrasUploadName } from '../../../src/shared/extras-names.mjs';
import { flagOn } from '../flags.mjs';

export function createPrefill({ host: el, deps, form }) {
  const {
    state, showView, router, applyRerun, refreshMentionHighlights, notePresetChange, applyRunTagsFromPreset, applyPreset, loadPresets,
  } = deps;

  let newPipelinePrefill = null; // one-shot card → New Pipeline handoff (§10.2 seam 7, consumed by Task 11)

  // The fields the person typed into since the last hand-off began: a card that lands late leaves their text there.
  const typed = new Set();
  el.form.addEventListener('input', (e) => typed.add(e.target));
  const put = (field, text) => { if (!typed.has(field) || !field.value) field.value = text; };

  function openNewPipeline(prefill) {
    newPipelinePrefill = prefill || null;
    state.askLink = null;   // a card link belongs to the hand-off that brought it (applyAskPrefill sets it again)
    // Run tags (#718): marked dirty, so the project defaults loaded by the prefill's project switch keep off them.
    if (prefill?.tags?.length) form.runTagInput.set(prefill.tags, { dirty: true });
    // hash already #new fires no hashchange — call showView directly (the
    // nav-click guard at the navLinks handler models this exact case).
    if (location.hash.slice(1) === 'new') showView('new');
    else location.hash = 'new';
  }

  // Apply a card handoff to the New Pipeline form (§10.2 seam 7). One-shot; runs
  // at the end of showView('new'). Async — the pickers and branch lists load
  // through their normal async loaders; every await keeps the user-visible form
  // consistent if they start typing meanwhile.
  async function applyAskPrefill() {
    if (!newPipelinePrefill) return;
    typed.clear();
    const visit = router.newFormVisit;   // a rerun hold belongs to this visit of the form only
    if (!state.projectsLoaded) {         // its project is picked from the list, and a later list would pick the last one used
      try { await deps.bootProjects; } catch { /* not loaded: the list as it is */ }
      // Why: Else a card opened on a later visit is filled in as this old one and loses its preset picks.
      if (visit !== router.newFormVisit) return;   // left meanwhile: a hand-off is for the visit it opened
    }
    const p = newPipelinePrefill;
    if (!p) return;                      // a second hand-off came meanwhile, and its call took it
    newPipelinePrefill = null;
    // 05-6: a chat card's link, for this visit only (leaving the form, another hand-off or a start drops it).
    state.askLink = p.askLink && typeof p.askLink.threadId === 'string' && typeof p.askLink.cardId === 'string'
      ? { threadId: p.askLink.threadId, cardId: p.askLink.cardId } : null;
    state.pinWorkflowId = p.pinWorkflow ? p.workflowId : null;
    // Why: Else a branch that an earlier card asked for stays wanted, and this run starts from it.
    form.wantBranches();   // what an earlier hand-off asked for ends here
    const targetLoad = form.setRunTarget(p.target === 'workspace' ? 'workspace' : p.target === 'none' ? 'none' : 'project');
    // The card's engine pick (none: the defaults the project change loads decide). Touched, so they keep off it.
    if (p.engine) { state.engineTouched = true; form.setRunEngine(p.engine); }
    // pick the source from the prefill (a plan, a Markdown handoff, else the prompt) — the three-step reset of the segment handler
    const hasPlan = !!(p.plan || p.planShow);   // a Rerun whose plan is gone sends only planShow: the Plan source, asking for one
    const src = hasPlan ? 'plan' : typeof p.promptMarkdown === 'string' ? 'markdown' : 'prompt';
    state.activePluginSource = null;
    el.sourceRadios.forEach((r) => { r.checked = r.value === src; });
    document.querySelectorAll('#source-seg button[data-src]').forEach((b) => {
      b.classList.toggle('on', b.dataset.src === src);
      b.setAttribute('aria-pressed', String(b.dataset.src === src)); // as the click handlers of task-source.mjs keep it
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
        // bare `Event` is Node's under the test globals and jsdom rejects it
        el.workspaceSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
      }
      form.wantBranches({ branch: p.sourceBranch, byKey: p.sourceBranchByKey });
      await targetLoad;   // as for a project below: its tail puts the stored workflow and the guardrail set back
    } else if (p.target === 'none') {
      // AWAITED for the same reason as below: setRunTarget('none') started an un-awaited onProjectChanged() whose loadConfig('') tail would reset the workflow picker.
      await form.onProjectChanged();
    } else if (p.projectDir || p.rerun) {
      // A rerun whose project is gone has no projectDir: the target is left empty (index 0), never the last project.
      const idx = p.projectDir ? state.projects.findIndex((x) => x && x.path === p.projectDir) : -1;
      if (idx >= 0) el.projectSelect.selectedIndex = idx + 1; // +1 past the placeholder
      else if (p.rerun) el.projectSelect.selectedIndex = 0;
      // AWAITED: onProjectChanged → loadConfig → loadWorkflowsInto/loadGuardrailsInto — un-awaited, that tail lands after our own awaits and resets both pickers.
      const configLoad = form.onProjectChanged();
      // Why: Start can be pressed during the wait below, and would send the wrong source branch.
      form.wantBranches({ branch: p.sourceBranch });   // before any wait: Start can be pressed from here on
      await configLoad;
    } else {
      if (p.sourceBranch) form.wantBranches({ branch: p.sourceBranch });
      if (p.pinWorkflow) await targetLoad;   // U-T4: its config tail must land before the chosen workflow is set
    }
    // The card's Runs in pick, AFTER the target change (it clears the touched flag); touched, so the defaults keep off it.
    // Why: A run-defaults answer that lands late would move this run back
    // to Local, outside the sandbox the card picked.
    if (p.execEnv) { state.execEnvTouched = true; form.setRunExecEnv(p.execEnv); }
    // Its engine again, for the same reason: the change cleared engineTouched, and its defaults read would swap it (05-6).
    if (p.engine) { state.engineTouched = true; form.setRunEngine(p.engine); }
    put(el.prompt, src === 'prompt' ? (p.prompt || '') : '');
    if (el.promptMarkdown && src === 'markdown') put(el.promptMarkdown, p.promptMarkdown);
    // The plan, and the request beside it in the pane's own field (never the Prompt field), on every way back in.
    form.planPane.set(hasPlan ? p.plan || null : null, hasPlan && p.planShow ? p.planShow : {});
    put(form.planRequestEl, hasPlan ? (p.prompt || '') : '');
    refreshMentionHighlights();
    const titleInput = document.getElementById('title');
    if (titleInput) put(titleInput, p.title || '');
    // Run-card attachment pills (spec D3): the card fetched the bytes; they land in
    // the same list the file picker fills, so submit uploads them as extras. The
    // handoff OWNS that list, like every other field here: a card with no pills must
    // clear whatever the user (or a previous card) left in it, never upload it.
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
    // BEFORE loadWorkflowsInto: that call renders the workflow config, which reveals the Memory
    // scope row — a `project` proposal must not land on the row's default `global` (B17).
    // No project has global memory only (U13): the Project scope button is hidden there.
    form.setMemoryScope(p.target === 'none' ? 'global' : p.memoryScope);
    await form.loadWorkflowsInto(p.workflowId);
    await form.loadGuardrailsInto(p.guardrailsId);
    if (el.advancedConfig) el.advancedConfig.open = true;
    if (el.sameAsSource && el.sameAsSource.checked) { el.sameAsSource.checked = false; form.paintSameAsSource(); }
    if (el.featureBranch) put(el.featureBranch, p.featureBranch || '');
    form.smartNaming?.reset({ keep: true });   // a prefilled name counts as typed: a later suggestion never overwrites it
    if (p.sameAsSource && el.sameAsSource) { el.sameAsSource.checked = true; form.paintSameAsSource(); }
    await applyCardSettings(p, visit);
    if (p.rerun) await applyRerun(p.rerun, visit);
  }

  /** A card's own picks (what its Start sends) over the preset applyPreset just put on the form (M10): the preset fills
   *  the rest. A pick that differs from the preset marks it modified, as the person changing it would. */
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
      // The card's branches over the preset's: member by member, unless the card names one branch for them all.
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

  /** The rest of a chat card's settings (05-6, C14), after the fields applyAskPrefill fills: its preset (which wins over a
   *  models hold, so the card sends none with it), its PR choice and its schedule (a card's hand-off owns both: one that
   *  names neither leaves neither from an earlier card), and the chat's requirements where that flag is on. */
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
      // Why: Without this a card that does not chain would start from the branch of the run before it, not its own.
      if (pick.after && !chains) {
        if (state.runTarget === 'workspace' && el.wsSourcePrevious) el.wsSourcePrevious.dataset.off = '1';
        else if (p.sourceBranch) form.wantBranches({ branch: p.sourceBranch });
        form.syncPreviousBranchEverywhere();
      }
    }
    const reqs = Array.isArray(p.requirements) ? p.requirements.filter((r) => r && Number.isInteger(r.seq)) : [];
    if (reqs.length && flagOn('requirements')) {
      form.newRunAttachStore.replace({ items: reqs.map((r) => ({ seq: r.seq })), scope: form.newRunAttachStore.get().scope });
      form.restoreNewRunAttach();   // the server names each one (and its state) in place of the bare seq
    }
  }

  return {
    get newPipelinePrefill() { return newPipelinePrefill; }, set newPipelinePrefill(v) { newPipelinePrefill = v; }, openNewPipeline,
    applyAskPrefill,
  };
}
