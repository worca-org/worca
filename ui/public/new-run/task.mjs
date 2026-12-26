// ui/public/new-run/task.mjs — the task typed in the New run form as one thing: read, set, cleared when a run took it, and offered
// again; and the names suggested for it (smart-naming.mjs).
import { formatTag, normaliseTags } from '../../../src/shared/run-tags.mjs';
import { prefillTags, splitByDimensions } from '../../../src/shared/tag-dimensions.mjs';
import { flagOn } from '../flags.mjs';
import { safeJson } from '../http.mjs';
import { icon } from '../icons.mjs';
import { $ } from '../page-util.mjs';
import { createSmartNaming } from '../smart-naming.mjs';

const sameTask = (a, b) => a.title === b.title && a.prompt === b.prompt && a.markdown === b.markdown
  && JSON.stringify(a.plan || null) === JSON.stringify(b.plan || null) && (a.planRequest || '') === (b.planRequest || '')
  && a.extras.length === b.extras.length && a.extras.every((f, i) => f === b.extras[i]);

export function createTask({ host: el, deps, form }) {
  const { scheduleMentionHighlight, state } = deps;

  // Smart run naming (flag smartRunNaming): the New run form's title / branch suggestion controller, built at boot.
  // Declared above everything that reads it, so an early paint finds null instead of a TDZ.
  let smartNaming = null;

  // #687: a started (or scheduled) run takes its TASK with it — title, prompt, markdown, the loaded
  // .md name, extra files — so the form never looks ready to start the same task twice. The CHOICES
  // (project, workflow, source, models, a branch the person picked) stay; a branch the form was filled in with goes, as the
  // task does. Reuse last task puts both back.
  let lastTask = null;
  function snapshotTask() {
    return {
      source: (el.sourceRadios.find((r) => r.checked) || {}).value || 'prompt',
      title: el.title.value, prompt: el.prompt.value, markdown: el.promptMarkdown.value,
      mdFileName: el.mdFileName.textContent, extras: [...form.extrasFiles],
      plan: form.planPane.value(), planRequest: form.planRequestEl.value,
      // Run on the source branch goes with the task: a cleared form never silently commits the next run onto its source.
      sameAsSource: !!el.sameAsSource?.checked,
    };
  }

  function setTask(t) {
    el.title.value = t.title;
    el.prompt.value = t.prompt;
    el.promptMarkdown.value = t.markdown;
    el.mdFileName.textContent = t.mdFileName;
    el.mdFile.value = '';
    form.planPane.set(t.plan || null);
    form.planRequestEl.value = t.planRequest || '';
    form.extrasFiles = [...t.extras];
    form.renderExtrasPills();
    if (el.sameAsSource && el.sameAsSource.checked !== !!t.sameAsSource) { el.sameAsSource.checked = !!t.sameAsSource; form.paintSameAsSource(); }
    scheduleMentionHighlight(el.prompt);
    scheduleMentionHighlight(el.promptMarkdown);
    smartNaming?.reset({ keep: !!(t.title || '').trim() });   // a restored or cleared task drops our suggestions, keeps typed names
  }
  /** After a start: clear the submitted task — unless something new was typed while it started. */
  function clearTask(submitted) {
    if (!sameTask(snapshotTask(), submitted)) return;
    lastTask = submitted;
    setTask({ title: '', prompt: '', markdown: '', mdFileName: '', extras: [] });
    { // #718 + #923: the next run starts from the project's defaults, the dimension keys in their slots; never this run's tags
      const sent = normaliseTags([...form.runTagInput.get(), ...form.runTagDims.get()]).tags;
      const { slots, rest } = splitByDimensions(state.runTagDefaults || [], state.tagDims.dims);
      const slotTags = Object.entries(slots).map(([key, value]) => formatTag({ key, value }));
      // The run just started is now the person's last used: a mandatory slot takes its value (project target only, D8).
      if (state.tagDims?.autofill && sent.length) state.tagDims.prefill = prefillTags(state.tagDims.dims, [], { projectDefaults: state.runTagDefaults || [], lastUsed: sent });
      form.runTagInput.set(rest, { clearText: true });
      form.runTagDims.set(Array.isArray(state.tagDims.prefill) ? state.tagDims.prefill : slotTags);
      form.paintRunTagDimsWarn();
    }
    el.reuseTask.hidden = false;
  }

  function wireReuseTask() {
    el.reuseTaskBtn.addEventListener('click', () => {
      const t = lastTask;
      if (!t) return;
      lastTask = null;
      el.reuseTask.hidden = true;
      if (t.source === 'prompt' || t.source === 'markdown' || t.source === 'plan') $(`#source-seg button[data-src="${t.source}"]`)?.click();
      // Why: After setTask the branch field would name the old source as the branch the run commits on.
      form.wantSpent();   // before the switch below, which names the source branch
      setTask(t);
    });
    // Typing a new task retires the offer, so Reuse can never overwrite it.
    for (const f of [el.title, el.prompt, el.promptMarkdown, form.planPane.el]) f.addEventListener('input', () => { el.reuseTask.hidden = true; });
  }

  function mountSmartNaming() {
    // Smart run naming (Labs): built once; every handler checks flagOn('smartRunNaming') itself, so it is inert while off.
    if (el.title && el.featureBranch && el.prompt && el.branchType && el.titleRetry) {
      window.__np.offSmartNaming?.();
      smartNaming = createSmartNaming({
        doc: document, el, flagOn, icon,
        getProjectDir: () => (state.runTarget === 'project' ? form.selectedProjectPath() || undefined : undefined),
        api: async (method, path, body, signal) => {
          try {
            const res = await fetch(path, body === undefined ? { method, signal }
              : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
            return res.ok ? await safeJson(res) : null;
          } catch (err) { return err?.name === 'AbortError' ? { aborted: true } : null; }
        },
      });
      window.__np.offSmartNaming = () => smartNaming?.dispose();
    }
  }

  return { snapshotTask, clearTask, get smartNaming() { return smartNaming; }, wireReuseTask, mountSmartNaming };
}
