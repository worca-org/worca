import { isPinnedAddon } from './model-addons.mjs';

export function recordStepSession(step, { sessionId, addon }) {
  const pin = isPinnedAddon(addon) ? addon : null;
  const newPin = pin !== null && step.addon?.sha256 !== pin.sha256;
  const newSession = typeof sessionId === 'string' && step.sessionId !== sessionId;
  if (newPin) step.addon = pin;
  if (newSession) {
    step.sessionId = sessionId;
    if (step.addon && !pin) delete step.addon;
  }
  return newSession || newPin;
}

export function resumeStepSession(ctx, step) {
  if (!step?.sessionId) return;
  ctx.resumeSessionId = step.sessionId;
  ctx.pinnedAddon = step.addon ?? null;
}

export function forgetStepSession(ctx) {
  ctx.resumeSessionId = undefined;
  ctx.pinnedAddon = undefined;
}

export function stateFrame(state) {
  const frame = JSON.parse(JSON.stringify(state));
  for (const step of Array.isArray(frame.steps) ? frame.steps : []) {
    if (step?.addon && typeof step.addon === 'object') delete step.addon.text;
  }
  return frame;
}
