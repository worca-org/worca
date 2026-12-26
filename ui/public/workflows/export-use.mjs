import { flagOn } from '../flags.mjs';

export function exportUseChoices(overview) {
  const versions = overview && Array.isArray(overview.versions)
    ? overview.versions.filter((v) => v && Number.isInteger(v.versionNo) && v.versionNo > 0) : [];
  if (!versions.length) return null;
  const liveVersionNo = Number.isInteger(overview.liveVersionNo) ? overview.liveVersionNo : null;
  const draftDiffers = liveVersionNo !== null && !!(overview.draft && overview.draft.changed);
  const options = [...versions].sort((a, b) => b.versionNo - a.versionNo).map((v) => {
    const note = typeof v.note === 'string' ? v.note.trim() : '';
    const parts = [`v${v.versionNo}`, ...(note ? [note] : []), ...(v.versionNo === liveVersionNo ? ['new runs use this'] : [])];
    return { value: String(v.versionNo), label: parts.join(' · ') };
  });
  options.push({ value: 'draft', label: draftDiffers ? 'Your draft (not saved as a version)' : 'Your draft' });
  const selected = liveVersionNo !== null && options.some((o) => o.value === String(liveVersionNo)) ? String(liveVersionNo) : 'draft';
  return { options, selected, liveVersionNo, draftDiffers };
}

export function exportUseHint(choices, value) {
  if (!choices || value !== 'draft' || !choices.draftDiffers) return '';
  return `Your draft differs from v${choices.liveVersionNo}, which new runs use.`;
}

export function exportUseValue(value) {
  if (value === 'draft') return 'draft';
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : undefined;
}

export function paintExportUse({ field, select, hint }, choices, { doc = globalThis.document, keep = false } = {}) {
  const prev = select.value;
  select.replaceChildren();
  for (const o of (choices && choices.options) || []) {
    const opt = doc.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    select.appendChild(opt);
  }
  if (choices) select.value = keep && choices.options.some((o) => o.value === prev) ? prev : choices.selected;
  field.classList.toggle('hidden', !choices);
  const text = exportUseHint(choices, choices ? select.value : '');
  hint.textContent = text;
  hint.classList.toggle('hidden', !text);
}

export function createExportUse({ doc, readVersions, modalHidden, guard, syncButtons }) {
  const st = { choices: null, seq: 0, loading: false };
  const byId = (id) => doc.getElementById(id);
  const els = () => ({ field: byId('export-use-field'), select: byId('export-use'), hint: byId('export-use-hint') });
  function open(item) {
    st.choices = null;
    st.seq++;
    st.loading = flagOn('workflowTests') && !!item.versionable;
    paintExportUse(els(), null, { doc });
  }
  function opened(workflowId) {
    if (st.loading) void load(workflowId);
  }
  async function load(workflowId) {
    const ticket = st.seq;
    const r = await readVersions(workflowId);
    if (ticket !== st.seq || modalHidden()) return;
    st.loading = false;
    const choices = r.ok ? exportUseChoices(r.overview) : null;
    if (choices) {
      st.choices = choices;
      const draw = () => paintExportUse(els(), choices, { doc });
      const g = guard();
      if (g) g.fill(draw); else draw();
    }
    byId('export-plan-btn').disabled = false;
    byId('export-apply-btn').disabled = false;
    syncButtons();
  }
  function close() {
    st.seq++;
  }
  function hold() {
    if (!st.loading) return;
    byId('export-plan-btn').disabled = true;
    byId('export-apply-btn').disabled = true;
  }
  const now = () => (st.choices ? exportUseValue(byId('export-use').value) : undefined);
  function withUse(opts) {
    const use = now();
    return use === undefined ? opts : { ...opts, use };
  }
  function jsonUrl(url) {
    const use = now();
    return `${url}${use === undefined ? '' : `?use=${encodeURIComponent(use)}`}`;
  }
  function bind(invalidatePlan) {
    byId('export-use').addEventListener('change', () => {
      paintExportUse(els(), st.choices, { doc, keep: true });
      invalidatePlan();
    });
  }
  return { open, opened, close, hold, loading: () => st.loading, withUse, jsonUrl, bind };
}
