import { jsonResult } from '../http.mjs';
import { scanLabels, scanRefusalEngine } from '../scan-engine-picks.mjs';
import { engineLabel, engineSwitchNote, usageLimitSwitches } from '../../../src/shared/engine-switch.mjs';
import { connectionKey, modelGroups, runsOn } from '../../../src/shared/connections.mjs';
import { modelOptionText } from '../model-options.mjs';

const ENGINE_UNGUARDED_LABEL = 'Allow unguarded: run without the rules this engine cannot enforce';

const modelFamilyOf = (id) => (/(fable|mythos|opus|sonnet|haiku)/i.exec(String(id || ''))?.[1] || '').toLowerCase();
export const menuPause = (menu) => ({ reason: menu.dataset.pauseReason || 'usage_limit', limitEngine: menu.dataset.limitEngine || null,
  limitScope: menu.dataset.limitScope || null, limitModel: menu.dataset.limitModel || null });

export const isEngineRefusal = (data, status) => status === 409 && !!data && data.code === 'engine-refused';

export function createResumeEngine({ deps }) {
  const { modelById, confirmModal, promptModal, resumeRunFromCard, resumePipeline } = deps;

  function paintResumeEngineItems(menu, runEngine, pause) {
    if (!menu) return;
    const saved = runEngine || 'claude';
    const offers = usageLimitSwitches(pause || {});
    const confirm = pause?.reason === 'model_confirm' && pause.modelConfirm?.model ? pause.modelConfirm.model : '';
    const mixed = !!pause?.mixed;
    const sig = `${saved}|${offers.join(',')}|${pause?.reason || ''}|${confirm}|${pause?.limitScope || ''}|${mixed ? 'mixed' : ''}`;
    if (menu.dataset.engineSig === sig) return;
    menu.dataset.engineSig = sig;
    const withModel = menu.querySelector('.resume-with-model');
    if (withModel) withModel.hidden = pause?.reason !== 'usage_limit' && pause?.reason !== 'model_confirm';
    if (withModel && pause?.reason === 'usage_limit' && pause.limitScope === 'model' && menu.firstElementChild !== withModel) menu.prepend(withModel);
    const confirmItem = menu.querySelector('.resume-confirm-model');
    if (confirmItem) {
      confirmItem.hidden = !confirm;
      if (confirm) { confirmItem.dataset.model = confirm; confirmItem.querySelector('b').textContent = `Continue on ${modelById(confirm)?.label || confirm}`; }
      else delete confirmItem.dataset.model;
    }
    menu.dataset.limitEngine = pause?.limitEngine || '';
    menu.dataset.pauseReason = pause?.reason || '';
    menu.dataset.limitScope = pause?.limitScope || '';
    menu.dataset.limitModel = pause?.limitModel || '';
    const savedItem = menu.querySelector('.resume-on-saved');
    if (savedItem) savedItem.querySelector('b').textContent = mixed ? 'Resume' : `Resume on ${engineLabel(saved)}`;
    const tpl = menu.querySelector('.resume-on-other[data-template]') || menu.querySelector('.resume-on-other');
    if (!tpl) return;
    tpl.dataset.template = '1'; tpl.hidden = true;
    menu.querySelectorAll('.resume-on-other:not([data-template])').forEach((b) => b.remove());
    for (const e of offers) {
      const item = tpl.cloneNode(true);
      delete item.dataset.template; item.hidden = false; item.dataset.engine = e;
      item.querySelector('b').textContent = `Resume on ${engineLabel(e)}`;
      item.querySelector('small').textContent = engineSwitchNote(e, { mixed });
      tpl.before(item);
    }
  }

  async function pickResumeModel(engine, pause) {
    const { data } = await jsonResult('GET', '/api/config');
    const rows = data.models || [];
    const premium = new Set(data.premiumModels || []);
    const spent = pause && pause.limitEngine ? `signin:${pause.limitEngine}` : null;
    const runnable = (m) => m && runsOn(m, engine) && !m.needsSignIn && !m.hidden && m.custom !== 'project';
    const family = pause?.limitScope === 'model' ? modelFamilyOf(pause.limitModel) : '';
    let offered;
    if (pause?.reason === 'model_confirm') offered = rows.filter((m) => runnable(m) && !premium.has(m.id));
    else if (family) {
      offered = rows.filter((m) => runnable(m) && modelFamilyOf(m.id) !== family);
      offered = [...offered.filter((m) => !premium.has(m.id)), ...offered.filter((m) => premium.has(m.id))];
    } else offered = rows.filter((m) => runnable(m) && connectionKey(m) !== spent);
    if (!offered.length) {
      await confirmModal({ title: 'No other model to resume with', message: `No model ${engineLabel(engine)} can run is set up on another connection. Add one on the Models page.`, confirmLabel: 'OK', cancelLabel: 'Close' });
      return null;
    }
    const options = modelGroups(offered, { engine }).flatMap((g) => g.models.map((m) => ({ value: m.id, text: modelOptionText(m), group: g.label })));
    const v = await promptModal({
      title: 'Switch model and continue',
      message: pause?.reason === 'model_confirm' ? 'Every remaining step of this run runs on the model you pick.'
        : family ? `Your ${family[0].toUpperCase()}${family.slice(1)} limit is spent; other models on the same sign-in still run. Every remaining step runs on the model you pick.`
          : 'Every remaining step of this run runs on the model you pick. A model on another provider has its own allowance.',
      confirmLabel: 'Resume',
      fields: [{ id: 'model', label: 'Model', options, value: options[0].value, required: true }],
    });
    return v && v.model ? v.model : null;
  }

  async function confirmEngineSwitch(engine, { mixed = false } = {}) {
    const name = engineLabel(engine);
    return !!(await confirmModal({ title: `Resume on ${name}?`, message: engineSwitchNote(engine, { mixed }), confirmLabel: `Resume on ${name}`, cancelLabel: 'Cancel' }));
  }
  async function engineRefusalRetry(data, engine, labels = {}) {
    const name = engineLabel(data.engines?.[0] || data.engine || engine);
    const res = await confirmModal({
      title: labels.title || `Not resumed on ${name}`,
      message: data.error || 'The engine refused this run.',
      messageTone: 'err',
      ...(data.overridable
        ? { checkbox: { label: ENGINE_UNGUARDED_LABEL }, confirmLabel: labels.confirmLabel || `Resume on ${name}`, cancelLabel: 'Cancel' }
        : { confirmLabel: 'OK', cancelLabel: 'Close' }),
    });
    return !!(data.overridable && res && res.ok && res.checked);
  }

  const scanEngineAsk = (engineOf) => ({
    when: (data, status, sent) => isEngineRefusal(data, status) && !sent.allowUnguardedEngine,
    ask: async (data, _status, sent) => {
      const engine = scanRefusalEngine(data, engineOf(sent));
      return (await engineRefusalRetry(data, engine, scanLabels(engine))) ? { patch: { allowUnguardedEngine: true } } : { decline: true };
    },
  });

  async function resumeRunOnEngine(runId, btn, engine, { offer = false } = {}) {
    const r = deps.runs.get(runId);
    if (!r || !engine) return;
    const mixed = Array.isArray(r.runEngines);
    if (engine === (r.runEngine || 'claude') && !(offer && mixed)) return resumeRunFromCard(runId, btn);
    if (!(await confirmEngineSwitch(engine, { mixed }))) return;
    return resumeRunFromCard(runId, btn, { engine });
  }

  async function resumePipelineOnEngine(p, runEngine, btn, engine, { offer = false, mixed = false } = {}) {
    if (!engine) return;
    if (engine === (runEngine || 'claude') && !(offer && mixed)) return resumePipeline(p, p.projectDir || null, btn);
    if (!(await confirmEngineSwitch(engine, { mixed }))) return;
    return resumePipeline(p, p.projectDir || null, btn, { engine });
  }

  return {
    paintResumeEngineItems, pickResumeModel, engineRefusalRetry, scanEngineAsk, resumeRunOnEngine,
    resumePipelineOnEngine,
  };
}
