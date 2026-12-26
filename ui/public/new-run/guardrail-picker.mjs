import { guardrailSummary } from '../guardrails-view.mjs';
import { safeJson } from '../http.mjs';
import { option } from '../page-util.mjs';
import { appendLog } from '../runs/log-pane.mjs';
import { bumpGen } from './workflow-picker.mjs';

export function createGuardrailPicker({ host: el, deps, form }) {
  const { state, activeSetup, schedulePolicyLine, notePresetChange } = deps;

  async function listGuardrailsApi() {
    try {
      const res = await fetch('/api/guardrails');
      const data = await safeJson(res);
      if (!res.ok || !Array.isArray(data.guardrails)) return null;
      if (typeof data.default === 'string' && data.default) state.guardrailsDefault = data.default;
      return data.guardrails;
    // Why: An empty list here would fall back to Permissive: a failed read must stay null.
    } catch { return null; }
  }

  function updateGuardrailsHint() {
    if (!el.guardrailsHint) return;
    const sel = state.guardrailSets.find((g) => g.id === state.guardrailsId) || null;
    if (!sel || sel.id === 'permissive') {
      el.guardrailsHint.textContent = 'Applies to every agent this run spawns. Permissive = no restrictions.';
      return;
    }
    const members = state.runTarget === 'workspace' ? ' across every workspace member' : '';
    el.guardrailsHint.textContent = `This run: ${guardrailSummary(sel.settings)}, applied uniformly${members}.`;
  }

  async function loadGuardrailsInto(selectId) {
    const sel = el.guardrailsSelect;
    if (!sel) return;
    const stale = bumpGen(sel);
    const sets = await listGuardrailsApi();
    // Why: An older read that lands last would put back the set picked before: the run gets the wrong policy.
    if (stale()) return;
    if (sets === null) {
      appendLog({ source: 'ui', level: 'error', text: 'guardrails: list failed', ts: Date.now() });
      updateGuardrailsHint();
      return;
    }
    const list = sets.length ? sets : [{ id: 'permissive', name: 'Permissive', settings: null }];
    state.guardrailSets = list;
    const dflt = list.some((g) => g.id === state.guardrailsDefault) ? state.guardrailsDefault : list[0].id;
    const want = selectId || state.guardrailsId || dflt;
    sel.innerHTML = '';
    list.forEach((g) => sel.appendChild(option(g.id, g.id === dflt ? `${g.name} (default)` : g.name)));
    if (activeSetup() && !list.some((g) => g.id === want)) {
      // Why: A preset's missing set stays picked: a fallback would start the run under another policy.
      state.guardrailsId = want;
      const o = option(want, '');
      o.textContent = `(missing) ${want}`;
      o.disabled = true;
      sel.appendChild(o);
    } else {
      state.guardrailsId = list.some((g) => g.id === want) ? want : dflt;
      if (state.guardrailsId !== want) {
        const name = (list.find((g) => g.id === dflt) || {}).name || dflt;
        form.setFormMsg(`Guardrail set "${want}" no longer exists. This run will use ${name}${dflt === 'permissive' ? ' (no restrictions)' : ''}.`, 'err');
      }
    }
    sel.value = state.guardrailsId;
    updateGuardrailsHint();
    // Why: At the Simple level this note is the only sign that another guardrail set applies to the run.
    form.paintHiddenSettings();
  }

  function wireGuardrailPicker() {
    if (el.guardrailsSelect) {
      el.guardrailsSelect.addEventListener('change', () => {
        state.guardrailsId = el.guardrailsSelect.value || 'permissive';
        // Why: Without this the team's default set replaces the install default a person picked on purpose.
        state.guardrailsTouched = true;
        form.showEngineRefusal(null);
        updateGuardrailsHint();
        schedulePolicyLine();
        notePresetChange();
      });
    }
  }

  return { updateGuardrailsHint, loadGuardrailsInto, wireGuardrailPicker };
}
