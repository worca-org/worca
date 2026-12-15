// src/core/helper-call/run-helper.mjs — a helper text job (a title, an overview, a PR description, the Auto classifier, a
// next-prompt suggestion) on the harness `pickEngine` allows. It sits beside helperCall (Requirements and the judge) and
// reuses title.mjs auxTextCall, the tool-less call a chat's own helper jobs already run on. Nothing falls back: an engine
// that is off, cannot run helper jobs or has no model for the job throws HelperRefused, and nothing is spawned.
import { auxTextCall } from '../title.mjs';
import { resolveJobModel, JobModelRefusal } from '../model-roles.mjs';
import { chatDescriptor } from '../engines/chat.mjs';
import { CHAT_MODEL } from '../engines/chat-descriptor.mjs';
import { pickEngine, refusalWords } from '../engines/pick.mjs';

/** A helper job that was refused before it spawned. `refusal`: `{code:'engine-off'|'engine-cannot', engine, purpose:'helper', why}`. */
export class HelperRefused extends JobModelRefusal {
  constructor(refusal) {
    super({ message: refusalWords(refusal), engine: refusal.engine });
    this.name = 'HelperRefused';
    this.code = refusal.code;   // 'engine-off' | 'engine-cannot': the 409 routes that answer a JobModelRefusal carry it
    this.refusal = refusal;
  }
}

// goose, opencode and qwen run a helper job locked down like their chat: engine tools off, no MCP server, a scrubbed env.
// Codex and Copilot keep the read-only spawn they have always had (I4); Claude keeps each caller's own options.
const LOCKED_DOWN = Object.freeze(['goose', 'opencode', 'qwen']);

/**
 * The spawn options of a helper job on `engine` (blank = the default harness): `{}` on Claude, else `{engine, sandbox, …}`.
 * @throws {HelperRefused} an engine `pickEngine` refuses for helper jobs (off, locked by the broker, Cursor, unknown)
 */
export function helperLaunch(engine, { scope = null } = {}) {
  const picked = pickEngine(engine || null, { purpose: 'helper', scope });
  if (picked.refusal) throw new HelperRefused(picked.refusal);
  const e = picked.engine;
  if (e === 'claude') return {};
  return LOCKED_DOWN.includes(e) ? { engine: e, sandbox: 'read-only', askLockdown: true, envScrub: true } : { engine: e, sandbox: 'read-only' };
}

/**
 * The model a helper `job` runs on `engine`: the job's role (or slot), else Worca's role default (Claude, Codex), else the
 * chat descriptor's own model (Copilot), else the Chat pick on that engine (`chatModel`: Goose, OpenCode, Qwen).
 * @returns {{model:(string|undefined), effort:(string|undefined)}}  `model` is undefined only for "Let <tool> decide"
 * @throws {HelperRefused} no model: the role is unset, or the engine has none to floor on
 */
export function helperModel(engine, job, { chatModel = null, scope = null, ...deps } = {}) {
  const refuse = (why) => new HelperRefused({ code: 'engine-cannot', engine, purpose: 'helper', why });
  const d = engine === 'claude' ? null : chatDescriptor(engine)?.suggestionModel ?? null;
  const floor = d === CHAT_MODEL ? (typeof chatModel === 'string' && chatModel ? chatModel : null) : d;
  let p;
  try { p = resolveJobModel(job, { ...deps, engine, scope, floor }); } catch (err) { throw refuse(err.message); }
  if (p.refusal) throw refuse(p.refusal.message);
  // "Let <tool> decide" (Claude's role): the call carries no model flag; the CLI picks its own.
  if (!p.model && p.source === 'cli-decides') return { model: undefined, effort: p.effort };
  if (!p.model) throw refuse('it has no model for this job');
  return { model: p.model, effort: p.effort };
}

/**
 * One helper text call. `model` empty takes helperModel's floor. `onDelta(text)`: the reply arrives whole, as one delta
 * (a harness that streams is not read incrementally here). Resolves the reply text; rejects with HelperRefused before
 * anything spawns, or with the call's own failure. The rest (`signal`, `onCost`, `bin`, `mock`, `run`…) is auxTextCall's.
 * @returns {Promise<string>}
 */
export async function runHelper(engine, { job, systemPrompt, prompt, model, effort, cwd, onDelta, chatModel, scope = null, roles, claudeAuth, owners, inCatalog, ...auxOpts } = {}) {
  const { engine: spawnEngine, sandbox, ...launchOpts } = helperLaunch(engine, { scope });
  const e = spawnEngine || 'claude';
  const pick = typeof model === 'string' && model.trim() ? { model: model.trim(), effort: undefined } : helperModel(e, job, { chatModel, scope, roles, claudeAuth, owners, inCatalog });
  const text = await auxTextCall(
    { systemPrompt, prompt, model: pick.model, engine: spawnEngine || null },
    { ...auxOpts, ...launchOpts, cwd, effort: effort ?? pick.effort },
  );
  if (text && typeof onDelta === 'function') onDelta(text);
  return text;
}
