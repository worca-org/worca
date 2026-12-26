import { jsonResult, refusalText } from '../http.mjs';
import { flagOn } from '../flags.mjs';
import { createDimensionEditor } from '../tag-input.mjs';
import { fetchLabels } from '../label-picker.mjs';
import { normaliseLabel } from '../../../src/shared/run-labels.mjs';
import { renderLabelsSection, runCount } from '../labels-settings.mjs';

function labelSettingsError(msg) {
  const e = document.getElementById('labelsSettingsError');
  if (e) { e.textContent = msg || ''; e.hidden = !msg; }
}

export function createTagsCard({ deps }) {
  const { settingsCardPainted, confirmModal, promptModal, mountSettingsCard } = deps;

  const tagDimsEditor = createDimensionEditor(document, { value: [] });
  let tagsTeam = null;
  let tagsLocal = { tagDimensions: [], enforceTags: false };

  function paintTagsTab() {
    const note = document.getElementById('tagsTeamNote');
    const sw = document.getElementById('tagsEnforce');
    const save = document.getElementById('tagDimsSave');
    const dimsLocked = !!tagsTeam?.dims;
    const enforceLocked = dimsLocked || tagsTeam?.enforce != null;
    tagDimsEditor.set(dimsLocked ? tagsTeam.dims : tagsLocal.tagDimensions);
    tagDimsEditor.setLocked(dimsLocked);
    if (sw) { sw.checked = enforceLocked ? tagsTeam?.enforce === true : tagsLocal.enforceTags === true; sw.disabled = enforceLocked; }
    if (note) { note.hidden = !tagsTeam; note.textContent = tagsTeam ? `Set by your team (${tagsTeam.home}).` : ''; }
    if (save) save.hidden = dimsLocked && enforceLocked;
    paintTagsEnforceNone();
    settingsCardPainted('tagDimsSave');
  }
  function paintTagsEnforceNone() {
    const sw = document.getElementById('tagsEnforce');
    const hint = document.getElementById('tagsEnforceNone');
    if (sw && hint) hint.hidden = !sw.checked || tagDimsEditor.get().some((d) => d.required);
  }
  function paintTagDimsSettings(data) {
    tagsLocal = { tagDimensions: Array.isArray(data?.tagDimensions) ? data.tagDimensions : [], enforceTags: data?.enforceTags === true };
    paintTagsTab();
  }
  async function loadLabelsSection() {
    const host = document.getElementById('labelsSettingsList');
    if (!host || !flagOn('runLabels')) return;
    const labels = await fetchLabels();
    host.replaceChildren(renderLabelsSection(document, labels, {
      onRename: (row) => void labelSettingsAct(() => renameLabelFlow(row, labels)),
      onDelete: (row) => void labelSettingsAct(() => deleteLabelFlow(row)),
    }));
  }
  async function labelSettingsAct(act) {
    labelSettingsError('');
    const r = await act();
    if (r && !r.ok) labelSettingsError(refusalText(r.status, r.data));
    if (r) await loadLabelsSection();
    await new Promise((res) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => res()) : setTimeout(res, 0)));
    document.querySelector('#labelsSettingsList .lbl-set-more')?.focus();
  }
  async function renameLabelFlow(row, labels) {
    const v = await promptModal({ title: 'Rename tag', fields: [{ id: 'label', label: 'Tag', value: row.label, required: true }] });
    if (!v) return null;
    const to = normaliseLabel(v.label).label;
    if (to === row.label) return null;
    if (to && labels.some((l) => l.label === to)
      && !(await confirmModal({ title: 'Merge tags', message: `Merge “${row.label}” into “${to}” on ${runCount(row.count)}?`, confirmLabel: 'Merge' }))) return null;
    return jsonResult('POST', '/api/labels/rename', { from: row.label, to: v.label });
  }
  async function deleteLabelFlow(row) {
    const ok = await confirmModal({ title: 'Delete tag', message: `Remove “${row.label}” from ${runCount(row.count)}?`, confirmLabel: 'Delete tag', danger: true });
    if (!ok) return null;
    return jsonResult('DELETE', `/api/labels/${encodeURIComponent(row.label)}`);
  }
  async function loadTagsTeam() {
    const { ok, data } = await jsonResult('GET', '/api/tag-dimensions');
    const next = ok ? data.team ?? null : null;
    // Why: This runs on every visit to the tab: a repaint each time would drop unsaved tag edits.
    if (JSON.stringify(next) === JSON.stringify(tagsTeam)) return;
    tagsTeam = next;
    paintTagsTab();
  }

  function readTagDims() {
    const body = {};
    if (!document.getElementById('tagsEnforce').disabled) body.enforceTags = document.getElementById('tagsEnforce').checked;
    if (!tagsTeam?.dims) body.tagDimensions = tagDimsEditor.get();
    return body;
  }

  function wire() {
    document.getElementById('tagDimsEditor')?.appendChild(tagDimsEditor.el);
    document.getElementById('tagsEnforce')?.addEventListener('change', () => {
      paintTagsEnforceNone();
      document.getElementById('tagDimsEditor')?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (const ev of ['input', 'change', 'click']) document.getElementById('tagDimsEditor')?.addEventListener(ev, () => paintTagsEnforceNone());
    mountSettingsCard({ card: 'tag-dims-settings-card', save: 'tagDimsSave', read: readTagDims,
      paint: (d) => { paintTagDimsSettings(d); deps.allTagDimsCache = null; } });
  }

  return {
    paintTagDimsSettings, loadLabelsSection, loadTagsTeam, wire,
  };
}
