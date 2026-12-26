import { rerunGate, rerunLinkModel } from '../run-rerun.mjs';
import { notify } from '../feedback.mjs';
import { typedSince } from '../modal-guard.mjs';
import { saveDialogError } from '../run-presets-picker.mjs';
import { RUN_PRESET_SAVED_NOTE, runPresetErrorText, runPresetRequest, runPresetScopeOptions } from '../run-presets-save.mjs';
import { mcpApi } from '../page-util.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';

export function paintRerunOf(row, rerunOf) {
  const dd = row && row.querySelector('.rd-kv-v');
  if (!dd) return;
  const m = rerunLinkModel(rerunOf);
  const sig = m ? `${m.href || ''}|${m.text}` : '';
  if (dd.dataset.sig === sig) return;
  dd.dataset.sig = sig;
  if (!m) { dd.replaceChildren(); return; }
  if (!m.href) { dd.textContent = m.text; return; }
  dd.replaceChildren(Object.assign(document.createElement('a'), { href: m.href, textContent: m.text }));
}

export function createRunToPreset({ deps }) {
  const { state, rerunRun, presetTargetNames, paintPresetMenu, loadPresets, promptModal } = deps;

  const runSetupKnown = new Map();
  async function paintRunSavePreset(btn, run, isCurrent) {
    if (!btn) return;
    const id = run && run.id;
    if (!id) { btn.hidden = true; btn.onclick = null; return; }
    if (!runSetupKnown.has(id)) {
      btn.hidden = true;
      const r = await mcpApi('GET', `/api/pipelines/${encodeURIComponent(id)}/setup`);
      if (!r.ok) return;
      runSetupKnown.set(id, (r.data && r.data.setup) || null);
    }
    if (!isCurrent()) return;
    const setup = runSetupKnown.get(id);
    btn.hidden = !setup;
    btn.onclick = setup ? () => void saveRunPresetDialog(run, btn) : null;
  }
  async function paintHdSavePreset(screen, data) {
    const run = data && data.state;
    return paintRunSavePreset(screen && screen.querySelector('.hd-save-preset'), run,
      () => !!deps.histDetailState && deps.histDetailState.data === data);
  }

  function paintRerunCarrier(btn, run) {
    if (!btn) return;
    const g = rerunGate({ status: String(run.status || '').toLowerCase(), live: !!run.live, hasRecord: !!run.id });
    btn.hidden = !g.offered;
    btn.disabled = g.disabled;
    btn.title = g.reason;
    btn.dataset.hint = g.hint;
    btn.onclick = g.offered && !g.disabled ? () => void rerunRun(run.id, run.title || '') : null;
  }
  const runLiveHere = (pipelineId) => [...deps.runs.values()].some((x) => x.pipelineId === pipelineId && !RD_TERMINAL.includes(x.status));

  async function saveRunPresetDialog(run, btn) {
    if (!state.presets.length) await loadPresets();
    const scopeOptions = runPresetScopeOptions(run, presetTargetNames());
    let name = '';
    let scope = scopeOptions[0].value;
    let error = '';
    for (;;) {
      const v = await promptModal({
        title: 'Save run setup as a preset', confirmLabel: 'Save preset',
        fields: [
          { id: 'name', label: 'Name', value: name, required: true, ...(error ? { hint: error } : {}) },
          { id: 'scope', label: 'Scope', value: scope, options: scopeOptions, hint: RUN_PRESET_SAVED_NOTE },
        ],
      });
      if (!v) return;
      name = v.name || '';
      scope = v.scope || 'global';
      error = saveDialogError(name, state.presets.map((p) => p.name));
      if (error) continue;
      const typed = typedSince(document);
      const r = await mcpApi('POST', `/api/pipelines/${encodeURIComponent(run.id)}/preset`, runPresetRequest(name, scope));
      if (!r.ok) {
        const text = runPresetErrorText(r.status, r.data);
        const gone = r.data && r.data.code === 'no-run-setup';
        if (gone) {
          runSetupKnown.set(run.id, null);
          if (btn) btn.hidden = true;
        }
        if (gone || typed()) {
          notify({ tone: 'err', title: 'Could not save the preset', detail: text });
          return;
        }
        error = text;
        continue;
      }
      state.presets = [...state.presets, r.data.preset];
      paintPresetMenu();
      notify({ tone: 'ok', title: `Saved preset "${r.data.preset.name}"`, detail: 'Pick it in New run or on the Chat home' });
      return;
    }
  }

  return {
    paintRunSavePreset, paintHdSavePreset, paintRerunCarrier, runLiveHere,
  };
}
