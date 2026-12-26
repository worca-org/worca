import { brokerEngineRefusal } from '../broker-client.mjs';
import { bridgedModelInfo } from '../config.mjs';
import { getEngine, selectRunEngine } from '../engines/index.mjs';
import { OPENCODE_DEFAULT_MODEL_OPT_IN } from '../engines/opencode.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { DesignRefusal } from './build.mjs';
import { resolveDesignModel } from './spawn-options.mjs';
import { gateRules } from '../guardrails.mjs';
import { envFlagIn } from '../model-env.mjs';
import { errText } from '../../shared/error-text.mjs';

export const DESIGN_ENGINES = Object.freeze({
  claude: Object.freeze({ gate: 'open', live: 'toolInput', cost: 'exact', confine: 'hook', readsOutsideCwd: true }),
  mock: Object.freeze({ gate: 'open', live: 'toolInput', cost: 'exact', confine: 'hook', readsOutsideCwd: true }),
  codex: Object.freeze({ gate: 'consent', live: 'watch', cost: 'reported', confine: 'sandbox', readsOutsideCwd: true }),
  copilot: Object.freeze({ gate: 'consent', live: 'watch', cost: 'unknown', confine: 'cwd', readsOutsideCwd: false }),
  cursor: Object.freeze({ gate: 'consent', live: 'watch', cost: 'unknown', confine: 'rules', readsOutsideCwd: true }),
  gemini: Object.freeze({ gate: 'consent', live: 'watch', cost: 'unknown', confine: 'rules', readsOutsideCwd: false }),
  goose: Object.freeze({ gate: 'refused', live: 'watch', cost: 'reported', confine: 'none', readsOutsideCwd: false }),
  opencode: Object.freeze({ gate: 'consent', live: 'watch', cost: 'reported', confine: 'rules', readsOutsideCwd: false }),
  qwen: Object.freeze({ gate: 'consent', live: 'watch', cost: 'unknown', confine: 'rules', readsOutsideCwd: false }),
});

const UNKNOWN_ROW = Object.freeze({ gate: 'refused', live: 'watch', cost: 'unknown', confine: 'none', readsOutsideCwd: false });
const BRIDGED_ROW = Object.freeze({ gate: 'open', live: 'toolEnd', cost: 'priced', confine: 'hook', readsOutsideCwd: true, bridged: true });
const HOOKED = new Set(['claude', 'mock']);

const GOOSE_REFUSAL = 'Goose cannot be held to one folder or kept from running commands, so Design does not run on it.';
const OPENCODE_NO_MODEL = 'OpenCode needs a model set in Settings before Design can run on it.';
const unknownRefusal = (engine) => `${engineLabel(engine)} has not been checked for Design, so it does not run here.`;
const sandboxReason = (label) => `${label} runs in its own sandbox, not under worca's guardrails: the sandbox holds writes to the design's folder, and worca cannot stop a command its agents run.`;
const unguardedReason = (label) => `${label} cannot be held to worca's guardrails: worca cannot stop a command its agents run, or a file they change outside this design.`;
const costReason = (label) => `${label} reports no cost, so worca's spend limits cannot stop it.`;
const rulesReason = (label, list) => `${label} cannot fully hold these rules: ${list.join(', ')}.`;
const projectNote = (label) => `${label} cannot read the picked project.`;

const flagOn = (env, name) => envFlagIn(env, name);

export function designEngineRow(engine, { models = [], bridged = bridgedModelInfo } = {}) {
  if (typeof engine !== 'string' || !Object.hasOwn(DESIGN_ENGINES, engine)) return UNKNOWN_ROW;
  if (engine === 'claude' && models.some((m) => bridged(m))) return BRIDGED_ROW;
  return DESIGN_ENGINES[engine];
}

function looseRules(adapter, rules) {
  if (adapter.capabilities?.permissionRules === false) return [];
  return [...new Set([...(adapter.unenforcedRules?.(rules) ?? []), ...(adapter.partialRules?.(rules) ?? [])])];
}

export function designEngineGate({
  engine, models = [], rules = null, allowed = false, project = false, adapterOf = getEngine,
  design = null, broker = brokerEngineRefusal, bridged = bridgedModelInfo,
  modelFor = (role) => resolveDesignModel(role, { engine, design }).model,
  env = process.env,
} = {}) {
  let row = designEngineRow(engine, { models, bridged });
  let adapter = null;
  try { adapter = adapterOf(engine); } catch { row = UNKNOWN_ROW; }
  const refuse = (error) => ({ ok: false, overridable: false, code: 'engine-refused', error, reasons: [error], notes: [], row });
  if (row.gate === 'refused' || !adapter) return refuse(engine === 'goose' && adapter ? GOOSE_REFUSAL : unknownRefusal(engine));
  const brokered = broker(engine, env);
  if (brokered) return refuse(brokered);
  for (const m of models) {
    const info = bridged(m);
    if (info?.ready === false) return refuse(info.message || `${m} cannot be reached yet.`);
  }
  if (engine === 'opencode' && !flagOn(env, OPENCODE_DEFAULT_MODEL_OPT_IN) && (!modelFor('lead') || !modelFor('builder'))) {
    return refuse(OPENCODE_NO_MODEL);
  }
  const label = engineLabel(engine);
  const caps = adapter.capabilities ?? {};
  const reasons = [];
  if (caps.allowedTools === false) reasons.push(row.confine === 'sandbox' ? sandboxReason(label) : unguardedReason(label));
  if (caps.cost === false) reasons.push(costReason(label));
  if (!HOOKED.has(engine)) {
    const loose = looseRules(adapter, gateRules(rules));
    if (loose.length) reasons.push(rulesReason(label, loose));
  }
  const notes = project && !row.readsOutsideCwd ? [projectNote(label)] : [];
  if (!reasons.length || allowed) return { ok: true, row, notes };
  return { ok: false, overridable: true, code: 'engine-gated', error: reasons[0], reasons, notes, row };
}

export function resolveDesignEngine({ explicit = null, projectKey = null } = {}) {
  try {
    return selectRunEngine(resolveRunEngine({ explicit, projectKey }).engine);
  } catch (err) {
    throw new DesignRefusal(400, errText(err));
  }
}

export function designEngineFor(design) {
  const stored = design?.engine;
  if (typeof stored === 'string' && stored.trim()) return { engine: stored, stored: true };
  return { engine: resolveDesignEngine({ projectKey: design?.projectKey ?? null }), stored: false };
}
