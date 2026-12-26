import { upstreamKey } from './model-roles.mjs';

export const UNCHOSEN_SOURCES = new Set(['worca-default', 'factory', 'auto', null]);

const unchosen = (source) => UNCHOSEN_SOURCES.has(source ?? null);
const isConfirmed = (confirmed, model) => Array.isArray(confirmed) && confirmed.includes(model);

export const isAlias = (id) => /^(opus|sonnet|haiku|fable)$/i.test(id) || !String(id).includes('-');

export function preStepVerdict({ model, source, step, confirmed = [], premium }) {
  if (model && premium(model) && unchosen(source) && !isConfirmed(confirmed, model)) {
    return { pause: true, model, detail: `Paused before ${step}: it would run on ${model}, a premium model nobody chose.` };
  }
  return { ok: true };
}

export function initVerdict({ requested, init, source, step, confirmed = [], premium, routed, wire }) {
  if (!init) return { ok: true };
  if (isConfirmed(confirmed, init)) return { ok: true };
  if (source === 'cli-decides') return premium(init) ? { ok: true, note: `Claude Code picked ${init} (premium).` } : { ok: true };
  if (!requested && premium(init)) {
    return { pause: true, model: init, detail: `Claude Code started ${step} on ${init}, a premium model nobody chose.` };
  }
  if (requested && !isAlias(requested) && !routed(requested) && upstreamKey(init) !== upstreamKey(requested)) {
    const sent = typeof wire === 'string' && wire ? wire : null;
    if (!sent || (!isAlias(sent) && upstreamKey(init) !== upstreamKey(sent))) {
      const via = sent && upstreamKey(sent) !== upstreamKey(requested) ? ` (sent to Claude Code as ${sent})` : '';
      return { pause: true, model: init, detail: `${step} asked for ${requested}${via} but Claude Code started ${init}.` };
    }
  }
  if (premium(init) && unchosen(source)) {
    return { pause: true, model: init, detail: `Claude Code started ${step} on ${init}, a premium model nobody chose.` };
  }
  return { ok: true };
}

export function checkConfirmModel(resumePoint, body) {
  const given = body && typeof body.confirmModel === 'string' ? body.confirmModel.trim() : '';
  if (!given) return null;
  const pending = resumePoint && resumePoint.pauseReason === 'model_confirm' && resumePoint.modelConfirm ? resumePoint.modelConfirm : null;
  if (!pending) return { status: 409, body: { code: 'confirm-not-pending', error: 'This run is not waiting for a model confirmation.' } };
  if (typeof body.model === 'string' && body.model.trim()) {
    return { status: 400, body: { code: 'confirm-and-switch', error: 'Confirm the model or switch it, not both.' } };
  }
  if (given !== pending.model) {
    return { status: 400, body: { code: 'confirm-mismatch', error: `The run is waiting to confirm ${pending.model}, not ${given}.` } };
  }
  return null;
}
