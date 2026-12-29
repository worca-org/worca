import { formatTag, normaliseTags } from '../../../src/shared/run-tags.mjs';
import { splitByDimensions, tagsProblemText } from '../../../src/shared/tag-dimensions.mjs';
import { capabilitiesOf } from '../../../src/shared/workflow-capabilities.mjs';
import { failedTitle } from '../action-errors.mjs';
import { safeJson } from '../http.mjs';
import { createDimensionSlots, createTagInput, fetchTagVocabulary } from '../tag-input.mjs';

export function createRunTags({ deps, form }) {
  const { state } = deps;

  const runTagInput = createTagInput(document, {
    label: 'Tags',
    suggest: () => fetchTagVocabulary(state.runTarget === 'workspace' ? null : state.projectDir),
    dims: () => state.tagDims?.dims || [],
  });

  let runTagDims = createDimensionSlots(document, []);

  const tagsAreAsked = () => !!state.tagDims?.enforce && !capabilitiesOf(state.workflowId).scansRuns;

  function runTagGate() {
    if (!tagsAreAsked()) return null;
    return tagsProblemText(state.tagDims.dims, normaliseTags([...runTagInput.get(), ...runTagDims.get()]).tags);
  }
  function paintRunTagDimsWarn(reason = null) {
    const opt = document.querySelector('.run-tags-field .opt');
    if (opt) opt.textContent = tagsAreAsked() && state.tagDims.dims.some((d) => d.required) ? '· a value for each required key' : '(optional)';
    const warn = document.getElementById('runTagDimsWarn');
    if (!warn) return;
    const gate = reason || runTagGate();
    if (state.tagDims.enforce || reason) {
      warn.hidden = !gate; warn.textContent = gate || ''; warn.classList.toggle('err', !!gate);
    } else {
      warn.hidden = true; warn.textContent = ''; warn.classList.remove('err');
    }
    form.applyBudgetToNewView();
  }
  function paintRunTagDims(info, tags) {
    state.tagDims = info && Array.isArray(info.dims) ? info : { source: null, home: null, dims: [], enforce: false };
    const dims = state.tagDims.dims;
    const next = createDimensionSlots(document, dims, { value: tags, edits: runTagDims.edits() });
    next.onChange(() => paintRunTagDimsWarn());
    runTagDims.el.replaceWith(next.el);
    runTagDims = next;
    const host = document.getElementById('runTagDimsField');
    if (host) host.hidden = !dims.length;
    paintRunTagDimsWarn();
  }

  let runTagDimsGen = 0;
  async function refreshRunTagDims() {
    const gen = ++runTagDimsGen;
    const q = state.runTarget === 'workspace'
      ? (state.selectedWorkspaceId ? `?workspaceId=${encodeURIComponent(state.selectedWorkspaceId)}` : null)
      : (state.projectDir ? `?projectDir=${encodeURIComponent(state.projectDir)}` : null);
    let info = null;
    if (q) { try { const r = await fetch(`/api/tag-dimensions${q}`); info = r.ok ? await safeJson(r) : null; } catch {} }
    if (gen !== runTagDimsGen) return;
    runTagInput.resetSuggestions();
    const { slots, rest } = splitByDimensions(state.runTagDefaults || [], info?.dims || []);
    if (!runTagInput.dirty()) runTagInput.set(rest);
    const slotTags = Array.isArray(info?.prefill) ? info.prefill : Object.entries(slots).map(([key, value]) => formatTag({ key, value }));
    paintRunTagDims(info, slotTags);
  }

  function wireRunTags() {
    document.getElementById('runTagsField')?.appendChild(runTagInput.el);
    document.getElementById('runTagDimsField')?.appendChild(runTagDims.el);
    state.tagDims = { source: null, home: null, dims: [], enforce: false };
    runTagInput.onChange(() => paintRunTagDimsWarn());
    document.getElementById('runTagsSaveDefault')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const key = state.runTagsProjectKey;
      if (!key) return;
      const label = 'Save as default';
      let msg = 'Saved';
      const tags = normaliseTags([...runTagInput.get(), ...runTagDims.get()]).tags;
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(key)}/tags/defaults`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags }),
        });
        const data = await safeJson(res);
        if (res.ok) state.runTagDefaults = (data && data.tags) || tags;
        else msg = (data && data.error) || `Could not save (HTTP ${res.status})`;
      } catch (err) { msg = failedTitle(err, (err && err.message) || 'Could not save', 'It may not have been saved'); }
      btn.textContent = msg;
      setTimeout(() => { btn.textContent = label; }, 2000);
    });
  }

  return { runTagInput, get runTagDims() { return runTagDims; }, runTagGate, paintRunTagDimsWarn, refreshRunTagDims, wireRunTags };
}
