// ui/public/settings/smart-naming-card.mjs — Settings › Runs › Smart run naming: what Worca suggests, the branch pattern with its
// preview, and the types.
import { jsonResult } from '../http.mjs';
import { flagOn, onFlagChange } from '../flags.mjs';
import { patternProblem, PRESET_TYPES, renderPattern, TYPE_RE } from '../../../src/shared/naming/pattern.mjs';

// Settings › Runs › Smart run naming (Labs, flag smartRunNaming). The rows stay editable while the flag is off (muted), so a
// team can prepare them. The master switch is the flag itself (bindFlagSwitch, below).
const snCard = () => document.getElementById('smart-naming-settings-card');
const SN_PREVIEW = { type: 'fix', slug: 'safari-sso-redirect-loop', ticket: 'proj-123' };
function snPaintMuted() {
  const card = snCard();
  if (!card) return;
  const off = !flagOn('smartRunNaming');
  for (const row of card.querySelectorAll('.drows > :not(#smartNamingMasterRow)')) row.setAttribute('aria-disabled', off ? 'true' : 'false');
}
function snPaintPreview() {
  const input = document.getElementById('smartNamingPattern');
  const out = document.getElementById('smartNamingPreview');
  if (!input || !out) return;
  const problem = patternProblem(input.value.trim());
  out.textContent = problem ? `Not usable: ${problem}.` : `Preview: ${renderPattern(input.value.trim(), SN_PREVIEW)}`;
  out.classList.toggle('warn', !!problem);
}
// The model is a helper job (Models › Jobs › Helper jobs › Run naming); the card only says which one runs and
// what a suggestion costs. /api/naming/config answers 404 while the flag is off, so the cost line waits for it.
async function snPaintCost(naming) {
  const out = document.getElementById('smartNamingCost');
  if (!out) return;
  const base = 'Shown in Statistics as Naming, never billed to the run.';
  out.textContent = base;
  if (flagOn('smartRunNaming')) {
    const c = naming || (await jsonResult('GET', '/api/naming/config')).data;
    const model = c?.picked?.model ? `${c.picked.model}${c.picked.source === 'auto' ? ' (cheapest ready)' : ''}. ` : '';
    if (c && typeof c.estimatedUsd === 'number') out.textContent = `${model}About 300 tokens in, 30 out: ≈ $${c.estimatedUsd.toFixed(5)} per suggestion. ${base}`;
    else if (model) out.textContent = `${model}${base}`;
  }
}

export function createSmartNamingCard({ deps }) {
  const { settingsCardPainted, mountSettingsCard, repaintJobs } = deps;
  let offFlag = () => {};        // ends the flag listener

  let snTypesOn = [];            // the enabled types, in order
  let snTypesAll = [];           // the toggles shown: the presets, then any custom type
  function snPaintTypes() {
    const host = document.getElementById('smartNamingTypes');
    const value = document.getElementById('smartNamingTypesValue');
    if (!host || !value) return;
    value.value = snTypesOn.join(',');
    host.replaceChildren(...snTypesAll.map((t) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'filter-chip'; b.textContent = t;
      b.setAttribute('aria-pressed', String(snTypesOn.includes(t)));
      b.addEventListener('click', () => {
        const msg = document.getElementById('smartNamingMsg');
        if (snTypesOn.includes(t) && snTypesOn.length === 1) { if (msg) msg.textContent = 'At least one type stays on.'; return; }
        if (msg) msg.textContent = '';
        snTypesOn = snTypesAll.filter((x) => (x === t ? !snTypesOn.includes(t) : snTypesOn.includes(x)));
        snPaintTypes();
        value.dispatchEvent(new window.Event('change', { bubbles: true }));
      });
      return b;
    }), (() => {
      const add = document.createElement('button');
      add.type = 'button'; add.className = 'filter-chip'; add.textContent = 'Add type';
      add.addEventListener('click', () => {
        const input = document.createElement('input');
        input.type = 'text'; input.className = 'input mono'; input.maxLength = 16; input.setAttribute('aria-label', 'New type'); input.size = 10;
        const take = () => {
          const t = input.value.trim().toLowerCase();
          const msg = document.getElementById('smartNamingMsg');
          if (!t) { snPaintTypes(); return; }
          if (!TYPE_RE.test(t)) { if (msg) msg.textContent = 'A type is a short lowercase word, such as perf.'; input.focus(); return; }
          if (msg) msg.textContent = '';
          if (!snTypesAll.includes(t)) snTypesAll = [...snTypesAll, t];
          if (!snTypesOn.includes(t)) snTypesOn = [...snTypesOn, t];
          snPaintTypes();
          value.dispatchEvent(new window.Event('change', { bubbles: true }));
        };
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); take(); } else if (e.key === 'Escape') snPaintTypes(); });
        input.addEventListener('blur', take);
        add.replaceWith(input);
        input.focus();
      });
      return add;
    })());
  }
  function paintSmartNamingSettings(data) {
    const d = data && data.smartNaming;
    const card = snCard();
    if (!d || !card) return;
    const set = (id, v) => { const n = document.getElementById(id); if (n) n.checked = !!v; };
    set('smartNamingTitle', d.suggestTitle); set('smartNamingBranch', d.suggestBranch); set('smartNamingRunId', d.addRunId);
    const trig = document.getElementById('smartNamingTrigger'); if (trig) trig.value = d.trigger;
    const pat = document.getElementById('smartNamingPattern'); if (pat) pat.value = d.pattern;
    snTypesOn = [...d.types];
    snTypesAll = [...new Set([...PRESET_TYPES, ...d.types])];
    snPaintPreview(); snPaintTypes(); snPaintMuted();
    settingsCardPainted('smartNamingSave');
    void snPaintCost(null);
  }
  function readSmartNamingForm() {
    return {
      suggestTitle: document.getElementById('smartNamingTitle').checked,
      suggestBranch: document.getElementById('smartNamingBranch').checked,
      addRunId: document.getElementById('smartNamingRunId').checked,
      trigger: document.getElementById('smartNamingTrigger').value,
      pattern: document.getElementById('smartNamingPattern').value.trim(),
      types: [...snTypesOn],
    };
  }
  /** The listeners of the page, put on once by app.js. */
  function wire() {
    document.getElementById('smartNamingPattern')?.addEventListener('input', snPaintPreview);
    mountSettingsCard({ card: 'smart-naming-settings-card', save: 'smartNamingSave', reset: 'smartNamingReset',
      read: () => ({ smartNaming: readSmartNamingForm() }), clear: () => ({ smartNaming: null }), paint: paintSmartNamingSettings });
    offFlag = onFlagChange('smartRunNaming', () => { snPaintMuted(); void snPaintCost(null); repaintJobs(); });
  }

  return {
    paintSmartNamingSettings, wire, destroy: () => offFlag(),
  };
}
