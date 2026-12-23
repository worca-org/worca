// ui/public/settings/tags-card.mjs — Settings › Tags: the tag rows a run is given, whether one is required, and the free tags in use.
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

  // Settings › Tags: the local tag rows and "Require mandatory tags" (a team policy that sets either locks it).
  const tagDimsEditor = createDimensionEditor(document, { value: [] });
  let tagsTeam = null;            // { home, dims, enforce } | null — GET /api/tag-dimensions (machine-wide)
  let tagsLocal = { tagDimensions: [], enforceTags: false };

  function paintTagsTab() {
    const note = document.getElementById('tagsTeamNote');
    const sw = document.getElementById('tagsEnforce');
    const save = document.getElementById('tagDimsSave');
    const dimsLocked = !!tagsTeam?.dims;
    const enforceLocked = dimsLocked || tagsTeam?.enforce != null;
    tagDimsEditor.set(dimsLocked ? tagsTeam.dims : tagsLocal.tagDimensions);
    tagDimsEditor.setLocked(dimsLocked);          // after set(): set() re-creates the rows
    if (sw) { sw.checked = enforceLocked ? tagsTeam?.enforce === true : tagsLocal.enforceTags === true; sw.disabled = enforceLocked; }
    if (note) { note.hidden = !tagsTeam; note.textContent = tagsTeam ? `Set by your team (${tagsTeam.home}).` : ''; }
    if (save) save.hidden = dimsLocked && enforceLocked;
    paintTagsEnforceNone();
    settingsCardPainted('tagDimsSave');
  }
  // The switch on with no tag ticked Mandatory requires nothing: say so, so turning it on never looks like it did nothing.
  function paintTagsEnforceNone() {
    const sw = document.getElementById('tagsEnforce');
    const hint = document.getElementById('tagsEnforceNone');
    if (sw && hint) hint.hidden = !sw.checked || tagDimsEditor.get().some((d) => d.required);
  }
  function paintTagDimsSettings(data) {
    tagsLocal = { tagDimensions: Array.isArray(data?.tagDimensions) ? data.tagDimensions : [], enforceTags: data?.enforceTags === true };
    paintTagsTab();
  }
  // s2: Settings › Tags › Free tags. Re-read on every visit to the tab.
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
    // The closing modal releases focus only at the next frame (as presetMenuAct): then move it onto the first row's ⋯.
    await new Promise((res) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => res()) : setTimeout(res, 0)));
    document.querySelector('#labelsSettingsList .lbl-set-more')?.focus();
  }
  async function renameLabelFlow(row, labels) {
    const v = await promptModal({ title: 'Rename tag', fields: [{ id: 'label', label: 'Tag', value: row.label, required: true }] });
    if (!v) return null;
    const to = normaliseLabel(v.label).label;   // undefined for a bad name: the server answers 400 with the reason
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
    // Runs on every visit to the tab: repaint only when the lock changed, so unsaved edits survive a tab switch.
    if (JSON.stringify(next) === JSON.stringify(tagsTeam)) return;
    tagsTeam = next;
    paintTagsTab();
  }

  /** A value the team policy sets is not sent. */
  function readTagDims() {
    const body = {};
    if (!document.getElementById('tagsEnforce').disabled) body.enforceTags = document.getElementById('tagsEnforce').checked;
    if (!tagsTeam?.dims) body.tagDimensions = tagDimsEditor.get();
    return body;
  }

  /** The card's listeners, put on once. */
  function wire() {
    document.getElementById('tagDimsEditor')?.appendChild(tagDimsEditor.el);
    document.getElementById('tagsEnforce')?.addEventListener('change', () => {
      paintTagsEnforceNone();
      document.getElementById('tagDimsEditor')?.dispatchEvent(new Event('input', { bubbles: true }));   // marks the card dirty (the tracker listens for input)
    });
    // A Mandatory tick, a row added or removed: the hint follows (the editor's own inputs bubble input / change / click).
    for (const ev of ['input', 'change', 'click']) document.getElementById('tagDimsEditor')?.addEventListener(ev, () => paintTagsEnforceNone());
    mountSettingsCard({ card: 'tag-dims-settings-card', save: 'tagDimsSave', read: readTagDims,
      paint: (d) => { paintTagDimsSettings(d); deps.allTagDimsCache = null; } });
  }

  return {
    paintTagDimsSettings, loadLabelsSection, loadTagsTeam, wire,
  };
}
