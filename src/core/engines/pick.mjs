// src/core/engines/pick.mjs
// The one place a harness (engine) is picked for a model-spawning job. Each harness is Default (the resolved `run.engine`),
// On (runs only when picked by hand) or Off (`engines.off`: never runs). Nothing falls back: a pick that is off, locked
// by the credential broker, unable to do the job, or not ready is REFUSED with a reason, never swapped for another
// harness (I1: the answer is `want` or the default, nothing else; I3: an off default is refused, never moved).
// Synchronous and probe-free: `ready` is the caller's own cached answer. Imports the settings cascade, the broker and the
// chat engine list; none of those import this file.
import { resolveSetting } from '../settings-cascade.mjs';
import { brokerEngineRefusal } from '../broker-client.mjs';
import { RUN_ENGINES } from '../model-env.mjs';
import { ENGINES, engineLabel } from '../../shared/engine-switch.mjs';
import { DESIGN_ENGINE_NAMES } from '../../shared/design-names.mjs';
import { CHAT_ENGINES } from './chat.mjs';

const has = (list, e) => list.includes(e);
const known = (e) => typeof e === 'string' && Object.hasOwn(ENGINES, e);

/** The harnesses whose run adapter enforces the `['Read','Write']` tool list or a write sandbox. `ENGINES[e].sandbox` is
 *  not that: it means an E2B remote sandbox can run the harness. Cursor has it, yet its adapter always passes `--force`
 *  and ignores `allowedTools`, so agent generation there would get a full shell. Same rows as the `repoHelpers` table. */
const AGENT_GEN_ENGINES = Object.freeze(['claude', 'codex', 'copilot']);

/** What each job needs of a harness. A helper job runs locked down like the chat, so `helper` is every Chat engine;
 *  `repoHelper` (a helper that reads the checkout) stays on the engines whose `helpers` flag says they can. */
export const CAN = Object.freeze({
  run: (e) => has(RUN_ENGINES, e),
  scan: (e) => has(RUN_ENGINES, e),
  chat: (e) => has(CHAT_ENGINES, e),
  helper: (e) => has(CHAT_ENGINES, e),
  repoHelper: (e) => known(e) && ENGINES[e].helpers === true,
  design: (e) => has(DESIGN_ENGINE_NAMES, e),
  requirements: (e) => has(CHAT_ENGINES, e),
  agentGen: (e) => has(AGENT_GEN_ENGINES, e),
});

// Said in "<Harness> cannot run <what>: <why>.".
const PURPOSE_WORDS = Object.freeze({
  run: { what: 'runs', why: 'it is not a run harness' },
  scan: { what: 'workspace scans', why: 'it is not a run harness' },
  chat: { what: 'chat', why: 'it has no verified chat lockdown' },
  helper: { what: 'helper jobs', why: 'it has no verified chat lockdown' },
  repoHelper: { what: 'helper jobs that read the repository', why: 'it does not run helper jobs' },
  design: { what: 'Design', why: 'Design does not build on it' },
  requirements: { what: 'Requirements', why: 'it has no verified chat lockdown' },
  agentGen: { what: 'agent generation', why: 'it has no write-capable run adapter' },
});
const OFF_WHY = 'it is off';
const NOT_READY = 'not ready';

/** The harnesses switched off at this scope (project > user; `[]` when unset). */
export function offEngines(scope = null) {
  return [...resolveSetting('engines.off', scope).value];
}

/** The harnesses that may start: every run engine, less the off ones and the ones the credential broker bars here. */
export function effectiveEngines(scope = null) {
  const off = offEngines(scope);
  return RUN_ENGINES.filter((e) => !off.includes(e) && !brokerEngineRefusal(e));
}

/**
 * @param {string|null|undefined} want  the harness asked for; blank means the default harness
 * @param {{purpose: keyof typeof CAN, scope?: object|string|null, ready?: (e:string)=>boolean|undefined}} o
 *   ready: the caller's cached answer; only `false` refuses.
 * @returns {{engine:string}|{refusal:{code:'engine-off'|'engine-cannot', engine:string, purpose:string, why:string}}}
 */
export function pickEngine(want, { purpose, scope = null, ready } = {}) {
  if (!Object.hasOwn(CAN, purpose)) throw new Error(`pickEngine: unknown purpose "${purpose}"`);
  const engine = typeof want === 'string' && want ? want : resolveSetting('run.engine', scope).value;
  const refuse = (code, why) => ({ refusal: { code, engine, purpose, why } });
  const lock = brokerEngineRefusal(engine);
  if (lock) return refuse('engine-off', lock);
  if (offEngines(scope).includes(engine)) return refuse('engine-off', OFF_WHY);
  if (!CAN[purpose](engine)) return refuse('engine-cannot', known(engine) ? PURPOSE_WORDS[purpose].why : 'it is not a harness Worca knows');
  if (typeof ready === 'function' && ready(engine) === false) return refuse('engine-cannot', NOT_READY);
  return { engine };
}

/** A refusal in the words a person reads. */
export function refusalWords({ code, engine, purpose, why }) {
  const label = engineLabel(engine);
  if (code === 'engine-off') return why === OFF_WHY ? `${label} is off. Turn it on in Models › Jobs.` : `${label} cannot run here: ${why}.`;
  if (why === NOT_READY) return `${label} is not ready.`;
  return `${label} cannot run ${PURPOSE_WORDS[purpose]?.what ?? purpose}: ${why}.`;
}
