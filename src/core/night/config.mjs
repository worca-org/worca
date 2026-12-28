import { HARNESS_EFFORTS } from '../../shared/connections.mjs';

export const NIGHT_KINDS = Object.freeze(['clarify', 'questions', 'form', 'gate', 'workflow', 'recovery']);
export const NIGHT_STRATEGIES = Object.freeze(['weights', 'analysis', 'mixed']);
export const NIGHT_CRITERIA = Object.freeze(['matchesMemory', 'reversible', 'smallestScope', 'codebaseConventions', 'cost']);
export const NIGHT_TOGGLES = Object.freeze(['auto', 'on', 'off']);
export const NIGHT_ACTOR = 'night-mode';
export const NIGHT_EFFORTS = HARNESS_EFFORTS.claude;
export const NIGHT_DEFAULT_EFFORT = 'medium';
const MODEL_ID_MAX_LEN = 200;

export const NIGHT_DEFAULTS = Object.freeze({
  enabled: false, window: null, timeZone: null, graceMinutes: 30, strategy: 'mixed',
  minConfidence: 60, minMargin: 25,
  criteria: Object.freeze({ matchesMemory: 3, reversible: 3, smallestScope: 2, codebaseConventions: 2, cost: 1 }),
  neverDecide: Object.freeze([]), spendCapUsd: null, maxDecisions: 20,
  maxExtraCycles: 0,
  allowCostCapOverride: false,
  deciderModel: null, deciderEffort: null,
});
export const NIGHT_FIELDS = Object.freeze(Object.keys(NIGHT_DEFAULTS));

export function nightNeverDecides(config, { kind, origin } = {}) {
  return config.neverDecide.includes(kind) || (kind === 'form' && origin != null && config.neverDecide.includes(origin));
}
const USER_TEAM_ONLY = new Set(['spendCapUsd']);
const NULLABLE = new Set(['window', 'timeZone', 'graceMinutes', 'spendCapUsd']);

const WINDOW_RE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

export function fieldError(field, v) {
  if (v === null && NULLABLE.has(field)) return null;
  switch (field) {
    case 'enabled': case 'allowCostCapOverride': return typeof v === 'boolean' ? null : 'must be true or false';
    case 'window': return typeof v === 'string' && WINDOW_RE.test(v) && v.slice(0, 5) !== v.slice(6) ? null : 'window must be "HH:MM-HH:MM" (24 h) with different start and end';
    case 'timeZone': return typeof v === 'string' && validTimeZone(v) ? null : 'timeZone must be an IANA time zone';
    case 'graceMinutes': return intIn(v, 1, 1440) ? null : 'graceMinutes must be an integer 1-1440 or null';
    case 'strategy': return NIGHT_STRATEGIES.includes(v) ? null : `strategy must be one of ${NIGHT_STRATEGIES.join(' | ')}`;
    case 'minConfidence': case 'minMargin': return intIn(v, 0, 100) ? null : `${field} must be an integer 0-100`;
    case 'criteria':
      if (!isObj(v)) return 'criteria must be an object of criterion → weight';
      for (const [k, w] of Object.entries(v)) {
        if (!NIGHT_CRITERIA.includes(k)) return `criteria: unknown criterion "${k}"`;
        if (!(typeof w === 'number' && Number.isFinite(w) && w >= 0 && w <= 10)) return `criteria.${k} must be a number 0-10`;
      }
      return null;
    case 'neverDecide': return Array.isArray(v) && v.every((k) => NIGHT_KINDS.includes(k)) ? null : `neverDecide must list kinds from ${NIGHT_KINDS.join(', ')}`;
    case 'spendCapUsd': return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 10_000 ? null : 'spendCapUsd must be a positive number or null';
    case 'maxDecisions': return intIn(v, 1, 500) ? null : 'maxDecisions must be an integer 1-500';
    case 'maxExtraCycles': return intIn(v, 0, 10) ? null : 'maxExtraCycles must be an integer 0-10';
    case 'deciderModel': return typeof v === 'string' && v.trim() !== '' && v === v.trim() && v.length <= MODEL_ID_MAX_LEN
      ? null : `deciderModel must be a model id (at most ${MODEL_ID_MAX_LEN} characters, no surrounding spaces)`;
    case 'deciderEffort': return NIGHT_EFFORTS.includes(v) ? null : `deciderEffort must be one of ${NIGHT_EFFORTS.join(' | ')}`;
    default: return `unknown night mode field "${field}"`;
  }
}

export function validateNightPatch(input, { level = 'user' } = {}) {
  if (!isObj(input)) throw Object.assign(new Error('nightMode must be an object'), { status: 400 });
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (level === 'project' && USER_TEAM_ONLY.has(k)) throw Object.assign(new Error(`${k} is set per user, not per project (it spans all runs)`), { status: 400 });
    const err = fieldError(k, v);
    if (err) throw Object.assign(new Error(`nightMode.${k}: ${err}`), { status: 400 });
    out[k] = Array.isArray(v) ? [...new Set(v)] : isObj(v) ? { ...v } : v;
  }
  return out;
}

function cleanLayer(layer, level) {
  const out = {};
  if (!isObj(layer)) return out;
  for (const f of NIGHT_FIELDS) {
    if (layer[f] === undefined) continue;
    if (level === 'project' && USER_TEAM_ONLY.has(f)) continue;
    if (!fieldError(f, layer[f])) out[f] = layer[f];
  }
  return out;
}

export function resolveNightConfig({ project = null, user = null, team = null } = {}) {
  const layers = [['project', cleanLayer(project, 'project')], ['user', cleanLayer(user, 'user')], ['team', cleanLayer(team, 'team')]];
  const config = {}; const sources = {};
  for (const f of NIGHT_FIELDS) {
    const hit = layers.find(([, l]) => l[f] !== undefined);
    config[f] = hit ? hit[1][f] : NIGHT_DEFAULTS[f];
    sources[f] = hit ? hit[0] : 'default';
  }
  config.criteria = { ...NIGHT_DEFAULTS.criteria, ...(config.criteria || {}) };
  config.neverDecide = [...config.neverDecide];
  return { config, sources };
}

export function teamNightLayer(get) {
  const out = {};
  for (const f of NIGHT_FIELDS) { const v = get(`night.${f}`); if (v !== undefined) out[f] = v; }
  return out;
}
