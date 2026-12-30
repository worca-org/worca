import { readBaseFile } from '../../gate/criteria.mjs';

export const DEFAULTS = { enabled: true, maxSteps: 80, maxMinutes: 16, maxCostUsd: 5 };
const LIMITS = { maxSteps: [5, 200], maxMinutes: [2, 20], maxCostUsd: [0.1, 50] };

export function validateTryout(obj) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'it must be a JSON object' };
  for (const k of Object.keys(obj)) if (k !== 'version' && !(k in DEFAULTS)) return { ok: false, error: `unknown key "${k.slice(0, 40)}"` };
  if (obj.version !== 1) return { ok: false, error: '"version" must be 1' };
  if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') return { ok: false, error: '"enabled" must be true or false' };
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    const v = obj[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (k === 'maxCostUsd' || Number.isInteger(v)))) return { ok: false, error: `"${k}" must be a number from ${min} to ${max}` };
  }
  const { version, ...rest } = obj;
  return { ok: true, value: { ...DEFAULTS, ...rest } };
}

export function loadTryout({ cwd, base, criteriaDir, read = readBaseFile }) {
  const path = `${criteriaDir}/tryout.json`;
  let text;
  try { text = read({ cwd, base, path }); } catch (e) { return { error: `${path} could not be read: ${e.message}` }; }
  if (text === null || text === undefined) return { config: { ...DEFAULTS } };
  let obj;
  try { obj = JSON.parse(text); } catch { return { error: `${path} is not valid JSON` }; }
  const r = validateTryout(obj);
  return r.ok ? { config: r.value } : { error: `${path} is not valid: ${r.error}` };
}

const FIRST_SHARE = 0.7;
const cents = (n) => Math.floor(n * 100) / 100;
export const costFor = (config, reviewLimit) => cents(Math.min(config.maxCostUsd, reviewLimit / 2));
export const firstCost = (total) => cents(total * FIRST_SHARE);
export const pointsCost = (total) => cents(total - firstCost(total));
export const pointsLimits = (config) => ({ ...config, maxSteps: Math.ceil(config.maxSteps * 0.6), maxMinutes: Math.ceil(config.maxMinutes * 0.6) });
