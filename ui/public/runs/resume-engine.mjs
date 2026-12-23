// ui/public/runs/resume-engine.mjs — a paused run resumed on another harness or model: the menu's rows, the model to pick, and the
// question when that harness cannot hold the run's guardrails.
import { jsonResult } from '../http.mjs';
import { scanLabels, scanRefusalEngine } from '../scan-engine-picks.mjs';
import { engineLabel, engineSwitchNote, usageLimitSwitches } from '../../../src/shared/engine-switch.mjs';
import { connectionKey, modelGroups, runsOn } from '../../../src/shared/connections.mjs';
import { modelOptionText } from '../model-options.mjs';

// Resume on another engine (src/shared/engine-switch.mjs): the Resume menus of the run page and
// the saved run, and the run page's usage-limit banner. The consent is New pipeline's own.
const ENGINE_UNGUARDED_LABEL = 'Allow unguarded: run without the rules this engine cannot enforce';

/** The model family a usage limit can be scoped to ("You've hit your Fable limit"), from an id; '' for none. */
const modelFamilyOf = (id) => (/(fable|mythos|opus|sonnet|haiku)/i.exec(String(id || ''))?.[1] || '').toLowerCase();
/** A Resume menu's pause, as its items read it at click time (paintResumeEngineItems wrote the dataset). */
export const menuPause = (menu) => ({ reason: menu.dataset.pauseReason || 'usage_limit', limitEngine: menu.dataset.limitEngine || null,
  limitScope: menu.dataset.limitScope || null, limitModel: menu.dataset.limitModel || null });

/** A resume the engine gate refused (409 engine-refused). */
export const isEngineRefusal = (data, status) => status === 409 && !!data && data.code === 'engine-refused';

export function createResumeEngine({ deps }) {
  const { modelById, confirmModal, promptModal, resumeRunFromCard, resumePipeline } = deps;

  /** A Resume menu's engine items: "Resume on <saved engine>" (what the button does) and, when the pause
   *  offers the switch (a usage limit the engine hit, as the banner and the History bar), one "Resume on
   *  <engine>" per other engine, whose line says what switching does. Every other engine is listed, ready
   *  or not (the user picks; the resume gate explains a refusal). The index.html `.resume-on-other` is the
   *  hidden template; clones go before it, and the menu's one delegated listener handles them. Every frame
   *  repaints, so an unchanged menu is left alone: re-cloning under an open menu would lose a click. */
  function paintResumeEngineItems(menu, runEngine, pause) {
    if (!menu) return;
    const saved = runEngine || 'claude';
    const offers = usageLimitSwitches(pause || {});
    const confirm = pause?.reason === 'model_confirm' && pause.modelConfirm?.model ? pause.modelConfirm.model : '';
    // A run whose steps use several harnesses: Resume keeps each on its own; an offer moves every step.
    const mixed = !!pause?.mixed;
    const sig = `${saved}|${offers.join(',')}|${pause?.reason || ''}|${confirm}|${pause?.limitScope || ''}|${mixed ? 'mixed' : ''}`;
    if (menu.dataset.engineSig === sig) return;
    menu.dataset.engineSig = sig;
    // Any usage limit — the sign-in's or a provider's: a model on another connection has its own allowance. A
    // model_confirm pause switches too: "Switch model and continue…".
    const withModel = menu.querySelector('.resume-with-model');
    if (withModel) withModel.hidden = pause?.reason !== 'usage_limit' && pause?.reason !== 'model_confirm';
    // A model-scoped limit (a "Fable limit"): another model on the same sign-in still runs, so switching leads.
    if (withModel && pause?.reason === 'usage_limit' && pause.limitScope === 'model' && menu.firstElementChild !== withModel) menu.prepend(withModel);
    // "Continue on <model>": confirms the premium model the run paused on (POST /api/resume confirmModel).
    const confirmItem = menu.querySelector('.resume-confirm-model');
    if (confirmItem) {
      confirmItem.hidden = !confirm;
      if (confirm) { confirmItem.dataset.model = confirm; confirmItem.querySelector('b').textContent = `Continue on ${modelById(confirm)?.label || confirm}`; }
      else delete confirmItem.dataset.model;
    }
    menu.dataset.limitEngine = pause?.limitEngine || '';   // read by the item's click (pickResumeModel)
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

  /** "Switch model and continue…" (a usage limit, or a model_confirm pause): the model every remaining step runs on.
   *  A usage limit offers the models the run's harness can run on another connection (src/shared/connections.mjs),
   *  grouped by provider — or, when the limit is one model family's (limitScope 'model'), the other families on the same
   *  sign-in too, non-premium first. A model_confirm pause offers every runnable non-premium model. null = cancelled. */
  async function pickResumeModel(engine, pause) {
    const { data } = await jsonResult('GET', '/api/config');
    const rows = data.models || [];
    const premium = new Set(data.premiumModels || []);
    // A sign-in's limit is spent for every model on that sign-in; a provider's names itself in the pause detail.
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

  /** Before a paused run moves to another engine: what that does. true = go. */
  async function confirmEngineSwitch(engine, { mixed = false } = {}) {
    const name = engineLabel(engine);
    return !!(await confirmModal({ title: `Resume on ${name}?`, message: engineSwitchNote(engine, { mixed }), confirmLabel: `Resume on ${name}`, cancelLabel: 'Cancel' }));
  }
  /** Show the gate's reason; when the consent lifts it, offer it. true = resend with allowUnguardedEngine.
   *  `labels`: { title, confirmLabel } for another start than a resume (a workspace scan); default: the resume's. */
  async function engineRefusalRetry(data, engine, labels = {}) {
    // The harness the refusal is about (a step pinned to another one included), else the run's.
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

  /** A scan the engine's guardrails refuse: offer the consent once. Declined, the caller tells the refusal as it is. */
  const scanEngineAsk = (engineOf) => ({
    when: (data, status, sent) => isEngineRefusal(data, status) && !sent.allowUnguardedEngine,
    ask: async (data, _status, sent) => {
      const engine = scanRefusalEngine(data, engineOf(sent));
      return (await engineRefusalRetry(data, engine, scanLabels(engine))) ? { patch: { allowUnguardedEngine: true } } : { decline: true };
    },
  });

  /** Resume a live paused run on `engine`: its own engine is the plain Resume, another asks first. On a run whose steps
   *  use several harnesses an offer (`offer`) of its own engine is a switch too: every step moves there. */
  async function resumeRunOnEngine(runId, btn, engine, { offer = false } = {}) {
    const r = deps.runs.get(runId);
    if (!r || !engine) return;
    const mixed = Array.isArray(r.runEngines);
    if (engine === (r.runEngine || 'claude') && !(offer && mixed)) return resumeRunFromCard(runId, btn);
    if (!(await confirmEngineSwitch(engine, { mixed }))) return;
    return resumeRunFromCard(runId, btn, { engine });
  }

  /** The saved run's resume on `engine` (History detail), as resumeRunOnEngine. */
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
