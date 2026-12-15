// src/core/requirements/feature-model.mjs — a feature's harness, model and effort as a step reads it (9c D2, D13), plus the
// helpers the default pick shares. Split out of model-choice.mjs so interview.mjs can use it without an import cycle.
import { createAskModels } from '../ask/models.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { modelForJob, resolveRoleModel } from '../model-roles.mjs';
import { engineReadiness } from '../engines/readiness.mjs';
import { requirementsEngines, notReadyWords } from '../helper-call/profiles.mjs';
import { pickEngine, refusalWords } from '../engines/pick.mjs';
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
  // B4: the user's own Claude settings sign the CLI in (as the interview reads them, A1.1 D6), and a model that runs signed out
  userSignIn: () => userClaudeSignIn(),
  runsSignedOut: (id) => claudeModelRunsSignedOut(id),
});
export const dd = (d) => ({ ...DEFAULTS, ...d });
/** dd with the scope the interview's job pick reads (a project's team roles, AC-3): the caller's `d.scope` wins. */
const withScope = (scope, d) => dd(scope ? { scope, ...d } : d);

export const claudePair = async (x) => {
  const m = await x.interviewModel(x);
  return { engine: 'claude', model: m.model ?? null, effort: m.effort ?? null };
};

/** The engine's own starting pick: the interview role model when the catalog runs it there, else the catalog default. */
export async function engineDefault(engine, x) {
  if (engine === 'claude') return claudePair(x);
  let cat = null;
  try { cat = await x.catalog(); } catch { cat = null; }
  const role = await x.roleModel(engine, x.scope);
  const hit = role && cat && (cat.models || []).find((m) => m.id.toLowerCase() === String(role).toLowerCase() && runsOn(m, engine));
  const model = hit ? hit.id : cat?.defaults?.[engine]?.model ?? null;
  return { engine, model, effort: null };
}

/** D2/D13: a feature's choice as it runs today. NULL = from before 9c (Claude, the A1.1 pair); a model that left the
 *  catalog = the engine's default + a notice; an effort the model no longer takes = no effort, no notice. */
export async function featureModel(f, d = {}) {
  const scope = f.scopeType && f.scopeKey ? scopeOf(f) : null;
  const x = withScope(scope, d);
  // Nothing runs on an off harness, a pin or a resume included; a feature with no model is Claude's, only while Claude is on.
  assertEngineOn((f.model && f.model.engine) || 'claude', scope ?? x.scope ?? null);
  if (!f.model) return { ...(await claudePair(x)), notice: null };
  const { engine, model, effort = null } = f.model;
  const r = await x.validate(model, effort ?? 'medium', { engine });
  if (r.ok) return { engine, model: r.model, effort, notice: null };
  if (/^effort /.test(r.error)) return { engine, model, effort: null, notice: null };
  // Only a model missing from an engine that IS available is removed; an unavailable engine's models are not listed at all,
  // so the stored pick stays and the step stops with D13's not-ready error.
  let cat = null;
  try { cat = await x.catalog(); } catch { cat = null; }
  const available = engine === 'claude' || !cat || (cat.models || []).some((m) => runsOn(m, engine));
  if (!available) return { engine, model, effort, notice: null };
  const def = await engineDefault(engine, x);
  if (!def.model) return { engine, model, effort, notice: null };
  return { ...def, notice: `${model} is no longer available, so this step used the default.` };
}

const readinessOf = async (x) => { try { return (await x.readiness()) || []; } catch { return []; } };

/**
 * Can Claude run Requirements (B4)? Signed in (its readiness), or not signed in but the user's Claude settings sign it in, or some of
 * its models run without the sign-in (a model profile env, an endpoint: claudeModelRunsSignedOut). `only` lists those models when
 * only they can run (null: every model); `ready` is false only when none can. `entry` is Claude's readiness row (null: none, ready).
 * `cat` is the catalog when the caller has it already.
 */
export async function claudeReach(list, x, cat = undefined) {
  const r = (Array.isArray(list) ? list : []).find((e) => e && e.name === 'claude') || null;
  if (!r || (r.ready && !r.broker)) return { ready: true, only: null, entry: r };
  if (r.broker || !/not signed in/i.test(String(r.reason || ''))) return { ready: false, only: null, entry: r };
  try { if (x.userSignIn()) return { ready: true, only: null, entry: r }; } catch { /* not known: the models decide */ }
  let c = cat;
  if (c === undefined) { try { c = await x.catalog(); } catch { c = null; } }
  const ok = (id) => { try { return !!x.runsSignedOut(id); } catch { return false; } };
  const only = ((c && c.models) || []).filter((m) => m && typeof m.id === 'string' && !m.needsSignIn && runsOn(m, 'claude') && ok(m.id)).map((m) => m.id);
  return only.length ? { ready: true, only, entry: r } : { ready: false, only: null, entry: r };
}

/** The scope a feature's settings read at: a project key, or the workspace layer. */
export function scopeOf(f) {
  return f.scopeType === 'workspace' ? { workspace: true } : { projectKey: f.scopeKey };
}

/** A refusal as an error a step records: code NOT_READY, the sentence for its message, the refusal on `refusal`. */
export const refusedError = (words, refusal) => Object.assign(new Error(words), { code: 'NOT_READY', engine: refusal?.engine, refusal });

/** Throws the off refusal when the harness is off or locked by the broker at this scope (other refusals are the caller's own checks). */
export function assertEngineOn(engine, scope = null) {
  const { refusal } = pickEngine(engine, { purpose: 'requirements', scope });
  if (refusal && refusal.code === 'engine-off') throw refusedError(refusalSentence(refusal, null), refusal);
}

/** A refusal in the D4/D13 words: the harness's own sentence (off, credential broker, not signed in, not installed, cannot read the repo). */
function refusalSentence(refusal, row) {
  const { code, engine, purpose, why } = refusal;
  if (code === 'engine-off') return /broker/i.test(why) ? notReadyWords(engine, why, { broker: true }).sentence : refusalWords(refusal);
  if (purpose === 'repoHelper' && why !== 'not ready') return `${engineLabel(engine)} can't read the repo, so it can't make a Product brief.`;
  if (why === 'not ready' && row) return notReadyWords(engine, row && row.reason, { broker: !!(row && row.broker) }).sentence;
  return `${engineLabel(engine)} can't run Requirements. Change the model.`;
}

/** Why the default engine cannot start a feature, or null when it can: `{ refusal, words }` from pickEngine. Claude is not probed
 *  (its sign-in is claudeReach's: the step stops with the sign-in sentence). */
async function refusalOf(engine, purpose, x, list, scope) {
  const rows = engine === 'claude' ? [] : await list();
  const row = rows.find((e) => e && e.name === engine) || null;
  const ready = (e) => (e === 'claude' ? undefined : x.engines().includes(e) && !(row && (row.broker || !row.ready)));
  const { refusal } = pickEngine(engine, { purpose, scope, ready });
  return refusal ? { refusal, words: refusalSentence(refusal, row) } : null;
}

/** The readiness list, read at most once per pick (only when a step of the pick needs it). */
const lazyReadiness = (x) => { let p = null; return () => (p ||= readinessOf(x)); };

/** D4: the New feature form's pick: the project's/workspace's Default engine, or a refusal (`choice: null`, `fallbackReason` its
 *  sentence, `refusal` the pick's): nothing starts on another harness. */
export async function defaultChoice(scope, d = {}) {
  const x = withScope(scope, d);
  const { engine } = x.resolveEngine(scope);
  const no = await refusalOf(engine, 'requirements', x, lazyReadiness(x), scope);
  if (no) return { choice: null, fallbackReason: no.words, refusal: no.refusal };
  return { choice: await engineDefault(engine, x), fallbackReason: null };
}

/** D18: like defaultChoice, but only a harness that reads the repo makes a Product brief (purpose repoHelper). */
export async function briefDefault(scope, d = {}) {
  const x = withScope(scope, d);
  const { engine } = x.resolveEngine(scope);
  const list = lazyReadiness(x);
  const no = (await refusalOf(engine, 'requirements', x, list, scope)) || (await refusalOf(engine, 'repoHelper', x, list, scope));
  if (no) return { choice: null, fallbackReason: no.words, refusal: no.refusal };
  return { choice: await engineDefault(engine, x), fallbackReason: null };
}

/** The harness's recommended (deep) model, or null. */
export function recommendedModel(engine, d = {}) {
  return dd(d).resolveRole(engine, 'deep')?.model ?? null;
}

/** D3: is this pick offerable? */
export async function checkChoice({ engine, model, effort } = {}, d = {}) {
  const x = dd(d);
  const off = typeof engine === 'string' && engine ? pickEngine(engine, { purpose: 'requirements', scope: x.scope ?? null }).refusal : null;
  if (off && off.code === 'engine-off') return { ok: false, error: refusalSentence(off, null) };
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
