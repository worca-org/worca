import { createAskModels } from '../ask/models.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { modelForJob, resolveRoleModel } from '../model-roles.mjs';
import { engineReadiness } from '../engines/readiness.mjs';
import { requirementsEngines, notReadyWords, noRepoStartsOn, capabilities } from '../helper-call/profiles.mjs';
import { runsOn, effortsOn } from '../../shared/connections.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { interviewModel } from './interview-model.mjs';
import { userClaudeSignIn } from '../claude-user-settings.mjs';
import { claudeModelRunsSignedOut } from '../claude-auth.mjs';

const real = createAskModels();
export const DEFAULTS = Object.freeze({
  resolveEngine: (scope) => resolveRunEngine(scope),
  engines: () => requirementsEngines(),
  readiness: () => engineReadiness(),
  roleModel: async (engine, scope) => (await modelForJob('requirementsInterview', { engine, ...(scope ? { scope } : {}) })).model,
  resolveRole: (engine, role) => resolveRoleModel(engine, role),
  catalog: () => real.askCatalog({ withSecrets: false }),
  validate: (model, effort, o) => real.validateModelEffort(model, effort, o),
  interviewModel,
  userSignIn: () => userClaudeSignIn(),
  runsSignedOut: (id) => claudeModelRunsSignedOut(id),
});
export const dd = (d) => ({ ...DEFAULTS, ...d });
const withScope = (scope, d) => dd(scope ? { scope, ...d } : d);

export const claudePair = async (x) => {
  const m = await x.interviewModel(x);
  return { engine: 'claude', model: m.model ?? null, effort: m.effort ?? null };
};

export async function engineDefault(engine, x) {
  if (engine === 'claude') return claudePair(x);
  let cat = null;
  try { cat = await x.catalog(); } catch { cat = null; }
  const role = await x.roleModel(engine, x.scope);
  const hit = role && cat && (cat.models || []).find((m) => m.id.toLowerCase() === String(role).toLowerCase() && runsOn(m, engine));
  const model = hit ? hit.id : cat?.defaults?.[engine]?.model ?? null;
  return { engine, model, effort: null };
}

export async function featureModel(f, d = {}) {
  const x = withScope(f.scopeType && f.scopeKey ? scopeOf(f) : null, d);
  if (!f.model) return { ...(await claudePair(x)), notice: null };
  const { engine, model, effort = null } = f.model;
  const r = await x.validate(model, effort ?? 'medium', { engine });
  if (r.ok) return { engine, model: r.model, effort, notice: null };
  if (/^effort /.test(r.error)) return { engine, model, effort: null, notice: null };
  let cat = null;
  try { cat = await x.catalog(); } catch { cat = null; }
  const available = engine === 'claude' || !cat || (cat.models || []).some((m) => runsOn(m, engine));
  if (!available) return { engine, model, effort, notice: null };
  const def = await engineDefault(engine, x);
  if (!def.model) return { engine, model, effort, notice: null };
  return { ...def, notice: `${model} is no longer available, so this step used the default.` };
}

const readinessOf = async (x) => { try { return (await x.readiness()) || []; } catch { return []; } };

export async function claudeReach(list, x, cat = undefined) {
  const r = (Array.isArray(list) ? list : []).find((e) => e && e.name === 'claude') || null;
  if (!r || (r.ready && !r.broker)) return { ready: true, only: null, entry: r };
  if (r.broker || !/not signed in/i.test(String(r.reason || ''))) return { ready: false, only: null, entry: r };
  try { if (x.userSignIn()) return { ready: true, only: null, entry: r }; } catch {}
  let c = cat;
  if (c === undefined) { try { c = await x.catalog(); } catch { c = null; } }
  const ok = (id) => { try { return !!x.runsSignedOut(id); } catch { return false; } };
  const only = ((c && c.models) || []).filter((m) => m && typeof m.id === 'string' && !m.needsSignIn && runsOn(m, 'claude') && ok(m.id)).map((m) => m.id);
  return only.length ? { ready: true, only, entry: r } : { ready: false, only: null, entry: r };
}

async function claudeChoice(x, reach) {
  const pair = await claudePair(x);
  if (reach && reach.only && !reach.only.some((id) => id.toLowerCase() === String(pair.model || '').toLowerCase())) {
    return { engine: 'claude', model: reach.only[0], effort: null };
  }
  return pair;
}

export function scopeOf(f) {
  return f.scopeType === 'workspace' ? { workspace: true } : { projectKey: f.scopeKey };
}

async function unreadyReason(engine, x, list) {
  if (!x.engines().includes(engine)) {
    return (engine === 'cursor' || engine === 'gemini') ? notReadyWords(engine, '').startsOn : `${engineLabel(engine)} can't run Requirements, so this starts on Claude.`;
  }
  if (engine === 'claude') return null;
  const r = (await list()).find((e) => e.name === engine);
  if (r && (r.broker || !r.ready)) return notReadyWords(engine, r.reason, { broker: !!r.broker }).startsOn;
  return null;
}

async function onClaude(x, list, reason) {
  const reach = await claudeReach(await list(), x);
  const choice = await claudeChoice(x, reach);
  if (reach.ready) return { choice, fallbackReason: reason };
  const r = reach.entry || {};
  return { choice, fallbackReason: notReadyWords('claude', r.reason, { broker: !!r.broker }).sentence };
}

const lazyReadiness = (x) => { let p = null; return () => (p ||= readinessOf(x)); };

export async function defaultChoice(scope, d = {}) {
  const x = withScope(scope, d);
  const { engine } = x.resolveEngine(scope);
  const list = lazyReadiness(x);
  const reason = await unreadyReason(engine, x, list);
  if (reason) return onClaude(x, list, reason);
  return { choice: await engineDefault(engine, x), fallbackReason: null };
}

export async function briefDefault(scope, d = {}) {
  const x = withScope(scope, d);
  const { engine } = x.resolveEngine(scope);
  const list = lazyReadiness(x);
  const reason = await unreadyReason(engine, x, list);
  if (reason) return onClaude(x, list, reason);
  if (!capabilities(engine).repo) return onClaude(x, list, noRepoStartsOn(engine));
  return { choice: await engineDefault(engine, x), fallbackReason: null };
}

export function recommendedModel(engine, d = {}) {
  return dd(d).resolveRole(engine, 'deep')?.model ?? null;
}

export async function checkChoice({ engine, model, effort } = {}, d = {}) {
  const x = dd(d);
  if (engine === 'cursor') return { ok: false, error: "Cursor can't run Requirements." };
  if (!x.engines().includes(engine)) return { ok: false, error: `${engine ? engineLabel(engine) : 'That harness'} can't run Requirements.` };
  const cat = await x.catalog();
  const entry = (cat.models || []).find((m) => typeof model === 'string' && m.id.toLowerCase() === model.toLowerCase());
  if (!entry) return { ok: false, error: `unknown model "${String(model).slice(0, 80)}"` };
  if (!runsOn(entry, engine)) return { ok: false, error: `${entry.id} doesn't run on ${engineLabel(engine)}.` };
  const e = effort == null || effort === '' ? null : effort;
  if (e !== null && !effortsOn(entry, engine).includes(e) && !(engine === 'claude' && entry.efforts.includes(e))) {
    return { ok: false, error: `effort "${e}" is not available for model "${entry.id}"` };
  }
  return { ok: true, choice: { engine, model: entry.id, effort: e } };
}
