// ui/public/new-run/guardrail-picker.mjs — the New run form's guardrail set: the picker and the line that says what the set does.
import { guardrailSummary } from '../guardrails-view.mjs';
import { safeJson } from '../http.mjs';
import { option } from '../page-util.mjs';
import { appendLog } from '../runs/log-pane.mjs';
import { bumpGen } from './workflow-picker.mjs';

export function createGuardrailPicker({ host: el, deps, form }) {
  const { state, activeSetup, schedulePolicyLine, notePresetChange } = deps;

  // Returns the guardrail-set list, or null on failure — callers must distinguish
  // "server answered" (built-ins are always present) from "the list could not be
  // fetched" (null), or a transient failure silently rebuilds the dropdown to
  // Permissive-only and reroutes the next run's policy.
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

  // Hint: the SELECTED set's summary (raw 5-key counts via guardrailSummary — the
  // run.json audit's denyCount additionally includes the Read/Edit expansion +
  // lifted repo rules, so the hint speaks in list counts, not audit numbers).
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

  // Fill #guardrailsSelect with every named set (built-ins first — server order),
  // preserving the active selection (state.guardrailsId). Mirrors loadWorkflowsInto.
  async function loadGuardrailsInto(selectId) {
    const sel = el.guardrailsSelect;
    if (!sel) return;
    const stale = bumpGen(sel);
    const sets = await listGuardrailsApi();
    // Why: An older read that lands last would put back the set picked before: the run gets the wrong policy.
    if (stale()) return;                     // a newer rebuild of this picker was issued meanwhile
    if (sets === null) {
      // List fetch failed: keep whatever the dropdown already shows (do NOT
      // rebuild to Permissive-only — that would silently reroute the next run's
      // policy) and note it non-blockingly in the log pane.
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
    // Fall back to the install default if the wanted id is gone (deleted set) —
    // and SAY so via the form's message line: a vanished selection must never
    // silently revert while the user believes it is still selected.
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
    form.paintHiddenSettings();   // a restored set that is not the default is named even where the mode hides the picker
  }

  function wireGuardrailPicker() {
    // Guardrails change: remember the run's set and refresh the summary hint.
    if (el.guardrailsSelect) {
      el.guardrailsSelect.addEventListener('change', () => {
        state.guardrailsId = el.guardrailsSelect.value || 'permissive';
        // Why: Without this the team's default set replaces the install default a person picked on purpose.
        state.guardrailsTouched = true;         // a team default never overrides a deliberate pick
        form.showEngineRefusal(null); // the refusal and any consent were for the OLD guardrail set
        updateGuardrailsHint();
        schedulePolicyLine();
        notePresetChange();
      });
    }
  }

  return { updateGuardrailsHint, loadGuardrailsInto, wireGuardrailPicker };
}
