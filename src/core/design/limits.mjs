import { MAX_SECTIONS } from './ids.mjs';

export const CALM_CAP = 3;
export const FAST_CAP = 12;
export const HOSTED_FAST_CAP = 6;
export const GLOBAL_AGENT_CAP = 24;

function positiveInt(raw) {
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

export function designCaps({ env = process.env, deployment = 'local' } = {}) {
  const builders = positiveInt(env?.WORCA_DESIGN_MAX_BUILDERS);
  const fast = builders !== null ? Math.min(builders, MAX_SECTIONS) : (deployment === 'hosted' ? HOSTED_FAST_CAP : FAST_CAP);
  return { fast, calm: Math.min(CALM_CAP, fast), global: positiveInt(env?.WORCA_DESIGN_MAX_AGENTS) ?? GLOBAL_AGENT_CAP };
}
