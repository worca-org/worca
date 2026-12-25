// ui/public/new-run/run-tags.mjs — the New run form's tags: the free field, one slot per dimension the team set up, and the check that
// holds Start back.
import { formatTag, normaliseTags } from '../../../src/shared/run-tags.mjs';
import { splitByDimensions, tagsProblemText } from '../../../src/shared/tag-dimensions.mjs';
import { failedTitle } from '../action-errors.mjs';
import { safeJson } from '../http.mjs';
import { createDimensionSlots, createTagInput, fetchTagVocabulary } from '../tag-input.mjs';

export function createRunTags({ deps, form }) {
  const { state } = deps;

  // Run tags (#718): the New run form's chip field. It starts from the
  // project's default tags; once the person edits it, later project changes leave it alone.
  // s2: suggestions follow the project and the target's policy dimensions.
  const runTagInput = createTagInput(document, {
    label: 'Tags',
    suggest: () => fetchTagVocabulary(state.runTarget === 'workspace' ? null : state.projectDir),
    dims: () => state.tagDims?.dims || [],
  });

  // Tag dimensions (slice 3): one slot per configured key above the free-form field. The slots own the
  // dimension keys; the free-form field keeps every other key. Required only warns, never blocks.
  let runTagDims = createDimensionSlots(document, []);

  /** Enforced tags (D12, D19): the one-line reason Start is disabled, or null. */
  function runTagGate() {
    if (!state.tagDims?.enforce) return null;
    return tagsProblemText(state.tagDims.dims, normaliseTags([...runTagInput.get(), ...runTagDims.get()]).tags);
  }
  /** The line under the tag field: enforced → the reason Start is off (or a server 422's `reason`); else today's warning. */
  function paintRunTagDimsWarn(reason = null) {
    const warn = document.getElementById('runTagDimsWarn');
    if (!warn) return;
    const gate = reason || runTagGate();
    if (state.tagDims.enforce || reason) {
      warn.hidden = !gate; warn.textContent = gate || ''; warn.classList.toggle('err', !!gate);
    } else {
      warn.hidden = true; warn.textContent = ''; warn.classList.remove('err');   // policy off: tags are optional
    }
    form.applyBudgetToNewView();                 // Start follows the gate
  }
  /** Rebuild the slots for a new target. */
  function paintRunTagDims(info, tags) {
    state.tagDims = info && Array.isArray(info.dims) ? info : { source: null, home: null, dims: [], enforce: false };
    const dims = state.tagDims.dims;
    // Keep only the slots the user touched (a cleared one stays empty); the untouched ones take this target's fill.
    const next = createDimensionSlots(document, dims, { value: tags, edits: runTagDims.edits() });
    next.onChange(() => paintRunTagDimsWarn());
    runTagDims.el.replaceWith(next.el);
    runTagDims = next;
    const host = document.getElementById('runTagDimsField');
    if (host) host.hidden = !dims.length;
    // The policy (Settings › Tags "Require mandatory tags", or team policy) decides: on with a tag ticked Mandatory, the
    // field says so and Start waits for it; off, tags are optional.
    const opt = document.querySelector('.run-tags-field .opt');
    if (opt) opt.textContent = state.tagDims.enforce && dims.some((d) => d.required) ? '· a value for each required key' : '(optional)';
    paintRunTagDimsWarn();
  }

  // Fetch the current target's dimensions and repaint. Its own generation counter, so a workspace
  // switch does not have to re-run loadRunDefaults (and its engine defaults).
  let runTagDimsGen = 0;
  async function refreshRunTagDims() {
    const gen = ++runTagDimsGen;
    // No target yet → no slots. Never fall back to the bare GET: that is the machine-wide union (D9).
    const q = state.runTarget === 'workspace'
      ? (state.selectedWorkspaceId ? `?workspaceId=${encodeURIComponent(state.selectedWorkspaceId)}` : null)
      : (state.projectDir ? `?projectDir=${encodeURIComponent(state.projectDir)}` : null);
    let info = null;
    if (q) { try { const r = await fetch(`/api/tag-dimensions${q}`); info = r.ok ? await safeJson(r) : null; } catch {} }
    if (gen !== runTagDimsGen) return;
    runTagInput.resetSuggestions();
    // #923: the project's defaults fill the field; the last run's tags are never copied.
    const { slots, rest } = splitByDimensions(state.runTagDefaults || [], info?.dims || []);
    if (!runTagInput.dirty()) runTagInput.set(rest);
    // D4: the server's pre-fill (project default → Default → last used, mandatory only) when it sent one.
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
      const tags = normaliseTags([...runTagInput.get(), ...runTagDims.get()]).tags;   // the dimension slots too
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
