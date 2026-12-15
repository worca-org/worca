// src/core/naming.mjs — Smart run naming (flag smartRunNaming, docs/feature-flags.md): the one branch-name
// entry point for starts that got no explicit name, and the single cheap model call behind the New run form.
import { flagEnabled } from './flags.mjs';
import { smartNaming } from './settings.mjs';
import { auxTextCall, sanitizeTitle, isRefusalTitle, capTitleWords, helperFloor, helperNeedsModel } from './title.mjs';
import { pickEngine, refusalWords } from './engines/pick.mjs';
import { runHelper, helperLaunch, HelperRefused } from './helper-call/run-helper.mjs';
import { sanitizeBranchName, suggestBranchName, deriveBranchSlug, listLocalBranches } from './worktree.mjs';
import { renderBranch, normalizeType } from '../shared/naming/pattern.mjs';
import { modelFacts } from './model-tiers.mjs';
import { modelForJob } from './model-roles.mjs';
import { listModels } from './config.mjs';

const shortOf = (id) => String(id || '').slice(0, 8) || 'run';

/** The one branch-name entry point for every start that did not get an explicit name.
 *  Flag off: exactly suggestBranchName. Flag on: the pattern, the first (fallback) type, no model. */
export function deriveBranchName({ prompt, title, pipelineId, ticket = '', projectDir } = {}, deps = {}) {
  if (!(deps.flagEnabled || flagEnabled)('smartRunNaming')) return suggestBranchName({ prompt, title, pipelineId });
  const cfg = (deps.settings || smartNaming)(projectDir ? { projectDir } : undefined);
  const slug = deriveBranchSlug({ prompt, title }) || 'feature';
  return sanitizeBranchName(renderBranch(cfg, { type: cfg.types[0], slug, ticket, id: shortOf(pipelineId) }));
}

/** An existing local branch is never silently reused for a name WE derived: append -shortId. */
export async function uniqueBranch(projectDir, name, pipelineId, list = listLocalBranches) {
  const have = new Set(await list(projectDir));
  return have.has(name) ? sanitizeBranchName(`${name}-${shortOf(pipelineId)}`) : name;
}

/** The scope a naming-class helper reads its harness (default, Off) at: the caller's, else the project's. */
const helperScope = (deps, projectDir) => deps.scope ?? (projectDir ? { projectDir } : null);

/** The default harness for a helper job, or the sentence saying why none may run (nothing falls back to Claude). */
function pickHelperEngine(scope) {
  const picked = pickEngine(null, { purpose: 'helper', scope });
  return picked.refusal ? { error: refusalWords(picked.refusal) } : { engine: picked.engine };
}

/** The Run naming job's pick when the caller passes none. Claude: over the project-less catalog. Any other default
 *  harness: the job's pick on that engine (its role, else its own model), no catalog check; no model there means the
 *  tool decides (no model flag). */
async function defaultNamingPick(engine = 'claude', scope = null) {
  try {
    if (engine === 'claude') return resolveNamingModel(await modelForJob('naming', { engine }), await listModels(''));
    const pick = await modelForJob('naming', { engine, scope: scope ?? undefined, floor: helperFloor(engine) });
    if (pick.refusal) return { model: null, effort: null, source: 'default', stale: null, refusal: pick.refusal };
    if (!pick.model) return { model: null, effort: pick.effort || null, source: 'cli-decides', stale: null, refusal: null };
    return { model: pick.model, effort: pick.effort || null, source: 'role', stale: null, refusal: null };
  } catch { return null; }
}

/** The caller's cached pick for `engine`, or null. A pick names the harness it was resolved on (`engine`): one resolved on another
 *  (the default harness changed since) holds that harness's model id, which means nothing here, so it is dropped and the
 *  job's own pick for this harness stands in. */
async function callerPick(deps, engine) {
  const pick = await deps.pickModel?.(engine);
  return pick && pick.engine && pick.engine !== engine ? null : pick ?? null;
}

/**
 * A helper text call on `engine` (the default harness, picked by pickEngine): runHelper when the job has a model. "Let the
 * tool decide" (no model) spawns with no model flag through auxTextCall, which applies the same helperLaunch. Rejects with
 * HelperRefused before anything spawns when the engine is off or cannot run helper jobs.
 * @returns {Promise<string>}
 */
export async function runHelperText(engine, { model, systemPrompt, prompt, scope = null, ...rest } = {}) {
  if (model) return runHelper(engine, { model, systemPrompt, prompt, scope, ...rest });
  helperLaunch(engine, { scope });
  // A harness that runs a job only on a model it is told has none here: refused, never spawned to fail in its adapter.
  if (helperNeedsModel(engine)) throw new HelperRefused({ code: 'engine-cannot', engine, purpose: 'helper', why: 'it has no model for this job' });
  return auxTextCall({ systemPrompt, prompt, engine: engine === 'claude' ? null : engine }, { ...rest, scope });
}

/**
 * Which model (and effort) a naming-class helper (Smart run naming, command summaries, automation triage) runs on,
 * from its job pick (model-roles.mjs modelForJob: the Models-page pair, else the Quick jobs role, else Worca's Quick
 * default): the pick while the catalog carries it, its effort dropped when the model does not offer it. "Let Claude
 * Code decide" (source 'cli-decides'): no model, and the helper still runs, with no model flag (namingRuns). A refusal
 * (Claude Code signed out, nothing set) or a model the catalog lacks: no model (`refusal` says why; the caller spawns
 * nothing). `stale` names a stored id the catalog no longer carries.
 * @param {{model?:string|null, effort?:string|null, source?:string, stale?:string|null, refusal?:object|null}|null} pick
 * @param {Array<object>} rows the effective catalog (listModels)
 * @param {Function} [_costOf] unused (kept for callers)
 * @returns {{model:string|null, effort:string|null, source:'settings'|'role'|'default'|'cli-decides', stale:string|null, refusal:object|null}}
 */
export function resolveNamingModel(pick, rows, _costOf) {
  if (pick?.source === 'cli-decides') return { model: null, effort: pick.effort || null, source: 'cli-decides', stale: pick.stale ?? null, refusal: null };
  const list = Array.isArray(rows) ? rows : [];
  const want = pick && typeof pick.model === 'string' ? pick.model.trim() : '';
  const fromSlot = pick?.source === 'slot' || pick?.source === 'explicit';
  const hit = want ? list.find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === want.toLowerCase()) : null;
  if (hit) {
    const effort = pick.effort && Array.isArray(hit.efforts) && hit.efforts.includes(pick.effort) ? pick.effort : null;
    return { model: hit.id, effort, source: fromSlot ? 'settings' : pick.source === 'worca-default' ? 'default' : 'role', stale: pick.stale ?? null, refusal: null };
  }
  return { model: null, effort: null, source: 'default', stale: (fromSlot && want) || pick?.stale || null, refusal: pick?.refusal ?? null };
}

/** Whether a naming-class helper runs on `chosen` (resolveNamingModel's answer): a model, or "Let Claude Code decide"
 *  (no model flag). A refusal, a stale stored id and no pick at all never run. */
export const namingRuns = (chosen) => !!chosen && (!!chosen.model || chosen.source === 'cli-decides');

const SYSTEM = (types) => [
  'You name a software task. Reply with ONE JSON object and nothing else:',
  '{"title": 2-5 words, no trailing period, "type": exactly one of ' + JSON.stringify(types) + ',',
  '"slug": 2-5 lowercase words joined by hyphens, "reason": under 15 words saying why that type}.',
  'If you are unsure of the type use ' + JSON.stringify(types[0]) + '. Never ask questions or add commentary.',
].join(' ');

/** Parse the model's reply; null when it is not a usable object. */
export function parseSuggestion(raw, types) {
  const m = /\{[\s\S]*\}/.exec(String(raw || ''));
  if (!m) return null;
  let o; try { o = JSON.parse(m[0]); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const whole = sanitizeTitle(String(o.title || ''));
  if (whole && isRefusalTitle(whole)) return null;
  const title = capTitleWords(whole);
  const slug = sanitizeBranchName(String(o.slug || '')).replace(/\//g, '-');
  if (!title && !slug) return null;
  return {
    title,
    type: normalizeType(o.type, types),
    slug,
    reason: String(o.reason || '').replace(/\s+/g, ' ').trim().slice(0, 140),
  };
}

/**
 * One model call -> { source:'model', title, type, slug, reason, branch, types, pattern, model } or
 * { source:'fallback', error }. Never throws. `deps.run` / `deps.onCost` inject the spawn and the cost sink;
 * `deps.pickModel` returns the resolved `{ model, effort }` (resolveNamingModel), or null.
 */
export async function suggestNames({ prompt, title = '', projectDir, signal, mock = false }, deps = {}) {
  const cfg = (deps.settings || smartNaming)(projectDir ? { projectDir } : undefined);
  const text = String(prompt || '').trim();
  if (!text) return { source: 'fallback', error: 'empty task' };
  // The server resolves the pair per suggestion (resolveNamingModel over the Run naming job). Nothing that runs (a
  // refusal, a stale id): the fallback name, nothing spawned. "Let Claude Code decide" runs with no model flag.
  // The harness is the default one (pickEngine); an Off or unable one skips the suggestion with its reason, nothing spawned.
  const scope = helperScope(deps, projectDir);
  const where = pickHelperEngine(scope);
  if (where.error) return { source: 'fallback', error: where.error };
  const chosen = (await callerPick(deps, where.engine)) ?? (await defaultNamingPick(where.engine, scope));   // the caller's pick, else the Run naming job's
  if (!namingRuns(chosen)) return { source: 'fallback', error: chosen?.refusal?.message || 'no model for run naming' };
  const model = chosen.model || undefined;
  try {
    const out = await runHelperText(where.engine, {
      job: 'naming',
      systemPrompt: SYSTEM(cfg.types),
      prompt: `Task:\n${text.slice(0, 2000)}${title ? `\n\nTitle the person wrote: ${title}` : ''}`,
      model, scope, cwd: projectDir, signal, mock, run: deps.run, onCost: deps.onCost, effortOverride: chosen?.effort || undefined,
    });
    const s = parseSuggestion(out, cfg.types);
    if (!s) return { source: 'fallback', error: 'the model did not return a usable name' };
    const slug = s.slug || deriveBranchSlug({ prompt: text, title: s.title }) || 'feature';
    return {
      source: 'model', ...s, slug, model: model || null, types: cfg.types, pattern: cfg.pattern, addRunId: cfg.addRunId,
      branch: sanitizeBranchName(renderBranch({ ...cfg, addRunId: false }, { type: s.type, slug, id: '' })),
    };
  } catch (err) {
    return { source: 'fallback', error: err?.name === 'AbortError' ? 'cancelled' : String(err?.message || err).slice(0, 200) };
  }
}

// #948 s3: a name for a topic group of chats, on the Run naming helper model. The prompt carries each chat's title
// and its first message, nothing else.
export const GROUP_NAME_CHATS = 20;
export const GROUP_NAME_CHARS = 300;
const groupSystem = (of = 'chats') => [
  `You name a group of ${of === 'runs' ? 'runs' : 'chats'} by the topic they share. Reply with ONE JSON object and nothing else:`,
  '{"name": 2-5 words, no trailing period}. Never ask questions or add commentary.',
].join(' ');

/** The user prompt: one numbered entry per item (title, then its first message, or a run's prompt), at most GROUP_NAME_CHATS. */
export function groupNamePrompt(chats, { of = 'chats' } = {}) {
  const runs = of === 'runs';
  const one = (c, i) => {
    const title = String(c.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const first = String(c.firstMessage || '').replace(/\s+/g, ' ').trim().slice(0, GROUP_NAME_CHARS);
    return `${i + 1}. Title: ${title || '(none)'}${first ? `\n   ${runs ? 'Prompt' : 'First message'}: ${first}` : ''}`;
  };
  return [runs ? 'Runs:' : 'Chats:', ...(chats || []).slice(0, GROUP_NAME_CHATS).map(one)].join('\n');
}

/** The name in the model's reply ('' when unusable). */
export function parseGroupName(raw) {
  const m = /\{[\s\S]*\}/.exec(String(raw || ''));
  if (!m) return '';
  let o; try { o = JSON.parse(m[0]); } catch { return ''; }
  const name = sanitizeTitle(String((o && o.name) || '')).slice(0, 60).trim();
  return name && !isRefusalTitle(name) ? capTitleWords(name) : '';
}

/** One model call -> { source: 'model', name, model } or { source: 'fallback', error }. Never throws. */
export async function suggestGroupName({ chats, of = 'chats', signal }, deps = {}) {
  if (!Array.isArray(chats) || !chats.length) return { source: 'fallback', error: 'no chats' };
  const scope = helperScope(deps, null);
  const where = pickHelperEngine(scope);
  if (where.error) return { source: 'fallback', error: where.error };
  const chosen = (await callerPick(deps, where.engine)) ?? (await defaultNamingPick(where.engine, scope));   // the caller's pick, else the Run naming job's
  if (!namingRuns(chosen)) return { source: 'fallback', error: chosen?.refusal?.message || 'no model for naming' };
  const model = chosen.model || undefined;
  try {
    const out = await runHelperText(where.engine, { job: 'naming', systemPrompt: groupSystem(of), prompt: groupNamePrompt(chats, { of }), model, scope,
      signal, run: deps.run, onCost: deps.onCost, effortOverride: chosen?.effort || undefined });
    const name = parseGroupName(out);
    return name ? { source: 'model', name, model: model || null } : { source: 'fallback', error: 'the model did not return a usable name' };
  } catch (err) {
    return { source: 'fallback', error: err?.name === 'AbortError' ? 'cancelled' : String(err?.message || err).slice(0, 200) };
  }
}

/** Today's name without its id: what the form shows when the model is unavailable (D10). */
export function legacyBranchHint(prompt, title) {
  return suggestBranchName({ prompt, title }).replace(/-run$/, '');
}

/** A deterministic suggestion that spawns nothing (mock mode: tests and CDP proofs). */
export function mockSuggestion(prompt, cfg) {
  const slug = deriveBranchSlug({ prompt }) || 'feature';
  const type = cfg.types[0];
  return {
    source: 'model', title: 'Mock title', type, slug, reason: 'mock', model: null, types: cfg.types, pattern: cfg.pattern, addRunId: cfg.addRunId,
    branch: sanitizeBranchName(renderBranch({ ...cfg, addRunId: false }, { type, slug, id: '' })),
  };
}

const EST_IN = 300;
const EST_OUT = 30;
/** About 300 input and 30 output tokens at the picked model's per-million price; null when unpriced. */
export function estimateNamingUsd(picked, rows = [], costOf = () => null) {
  if (!picked?.model) return null;
  const f = modelFacts(rows, { costOf }).find((x) => x.id === picked.model);
  if (!f?.price) return null;
  return (EST_IN * f.price.input + EST_OUT * f.price.output) / 1e6;
}
