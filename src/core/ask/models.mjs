import { listModels as realListModels, EFFORTS, engineOfModel as realEngineOf, claudeAuthForRoles } from '../config.mjs';
import { listPluginModels as realPluginModels, pluginModelSecretStatus as realSecretStatus } from '../plugin-models.mjs';
import { ASK_LIMITS } from './limits.mjs';
import { brokerEnabled, brokerEngineRefusal } from '../broker-client.mjs';
import { effortlessModels as realEffortless } from '../bridge/upstream.mjs';
import { findBridgedEntry, isOpenRouterEntry } from '../bridge/registry.mjs';
import { providerConfig } from '../settings.mjs';
import { effortsForEngine, ASK_ENGINES } from '../model-env.mjs';
import { resolveSetting } from '../settings-cascade.mjs';
import { resolveJobModel } from '../model-roles.mjs';
import { chatDescriptor, chatEngineNotInstalled as realNotInstalled } from '../engines/chat.mjs';
import { engineSetupDocs } from '../../shared/engine-setup.mjs';
import { harnessesOf, runsOn, effortsOn, PROVIDER_LABELS } from '../../shared/connections.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { ROLE_DEFAULT_HARNESSES } from '../role-defaults.mjs';

export const ENGINE_LABEL = Object.freeze(Object.fromEntries(ASK_ENGINES.map((e) => [e, engineLabel(e)])));
const NO_EFFORT_PLACEHOLDER = 'medium';
export function chatEngine(thread, { engineOf = realEngineOf } = {}) {
  if (thread && ASK_ENGINES.includes(thread.engine)) return thread.engine;
  const own = thread && typeof thread.model === 'string' ? engineOf(thread.model) : null;
  return ASK_ENGINES.includes(own) ? own : 'claude';
}
export function defaultAskPrefs(models = []) {
  try {
    const slots = {}; const refusals = {};
    for (const e of ASK_ENGINES) {
      const first = (Array.isArray(models) ? models : []).find((m) => m && !m.hidden && runsOn(m, e))?.id || null;
      const pick = resolveJobModel('chat', { engine: e, floor: first });
      if (pick.refusal) refusals[e] = { code: pick.refusal.code, message: pick.refusal.message, role: pick.refusal.role };
      else slots[e] = { model: pick.model, effort: pick.effort ?? null, source: pick.source };
    }
    return { engine: resolveSetting('askEngine').value, slots, refusals };
  } catch { return { engine: 'claude', slots: {}, refusals: {} }; }
}

function realIsOpenRouterModel(id) {
  try {
    const e = findBridgedEntry(id);
    return !!e && isOpenRouterEntry(e.upstream, providerConfig('openai'));
  } catch { return false; }
}

export function createAskModels({
  listModels = realListModels,
  pluginModels = realPluginModels,
  secretStatus = realSecretStatus,
  defaults = ASK_LIMITS,
  effortless = realEffortless,
  askPrefs = defaultAskPrefs,
  warmAuth = claudeAuthForRoles,
  isOpenRouterModel = realIsOpenRouterModel,
  notInstalled = realNotInstalled,
  ...engineAvailable
} = {}) {
  const available = (e) => (typeof engineAvailable[`${e}Available`] === 'function' ? engineAvailable[`${e}Available`]() : !!chatDescriptor(e)?.lockdown());
  function missingSecretsByIdLc() {
    const byPlugin = new Map();
    const out = new Map();
    for (const m of pluginModels()) {
      const needed = Array.isArray(m.secrets) ? m.secrets : [];
      if (!needed.length) continue;
      if (!byPlugin.has(m.plugin)) byPlugin.set(m.plugin, secretStatus(m.plugin) || []);
      const missing = byPlugin.get(m.plugin).filter((s) => needed.includes(s.key) && !s.set).map((s) => s.key);
      if (missing.length) out.set(m.id.toLowerCase(), missing);
    }
    return out;
  }

  function pickDefault(models, engine = 'claude', slot = null) {
    const own = models.filter((m) => runsOn(m, engine));
    const visible = own.filter((m) => !m.hidden);
    const pool = visible.length ? visible : own;
    const named = slot && typeof slot.model === 'string' && slot.model ? slot.model : null;
    const suggested = !slot?.source || slot.source === 'worca-default' || slot.source === 'engine-floor';
    const byId = (id) => (id ? (suggested ? pool : own).find((m) => m.id.toLowerCase() === String(id).toLowerCase()) : null);
    const hit = byId(named) || (named && !suggested && ROLE_DEFAULT_HARNESSES.includes(engine) ? null : pool[0]) || null;
    if (!hit) return null;
    const efforts = hit.efforts.length ? hit.efforts : [...effortsForEngine(engine)];
    const want = (slot && slot.effort) || (engine === 'claude' ? defaults.defaultEffort : 'medium');
    const fallback = engine === 'claude' ? (efforts.includes('high') ? 'high' : efforts[0]) : (efforts.includes('medium') ? 'medium' : efforts[0]);
    return { model: hit.id, effort: efforts.includes(want) ? want : fallback };
  }

  async function askCatalog({ withSecrets = true } = {}) {
    const all = await listModels('');
    const models = [];
    const unavailable = [];
    const noEffort = effortless();
    let missing = null;
    for (const m of all) {
      if (!m || typeof m.id !== 'string') continue;
      if (m.custom === 'project') continue;
      const runnable = (e) => e === 'claude' || available(e) && !brokerEngineRefusal(e);
      const problem = (e) => (e === 'claude' ? null : chatDescriptor(e).modelProblem(m.id));
      const chatHarnesses = harnessesOf(m).filter((e) => ASK_ENGINES.includes(e) && runnable(e));
      if (m.hidden !== true) {
        for (const e of chatHarnesses) {
          const why = problem(e);
          if (why) unavailable.push({ id: m.id, label: typeof m.label === 'string' && m.label ? m.label : m.id, engine: e, reason: why, short: chatDescriptor(e).modelProblemShort(m.id) || why });
        }
      }
      const harnesses = chatHarnesses.filter((e) => !problem(e));
      if (!harnesses.length) continue;
      const engine = harnesses.includes(m.engine || 'claude') ? (m.engine || 'claude') : harnesses[0];
      const custom = m.custom === 'global' || m.custom === 'plugin' ? m.custom : false;
      const entry = {
        id: m.id,
        label: typeof m.label === 'string' && m.label ? m.label : m.id,
        efforts: Array.isArray(m.efforts) && (m.efforts.length || engine === 'claude' || engine === 'codex') ? [...m.efforts] : [...effortsForEngine(engine)],
        custom,
        hasEnv: m.hasEnv === true,
      };
      const effortless = !entry.efforts.length && (!effortsForEngine(engine).length || engine === 'codex');
      if (effortless) entry.efforts = [NO_EFFORT_PLACEHOLDER];
      if (engine !== 'claude') entry.engine = engine;
      if (custom === 'plugin' && typeof m.plugin === 'string' && m.plugin) entry.plugin = m.plugin;
      if (m.hidden === true) entry.hidden = true;
      if (noEffort.has(m.id) || effortless) entry.noEffort = true;
      if (m.costUnreliable === true) entry.costUnreliable = true;
      if (m.bridged) {
        entry.bridged = m.bridged;
        if (m.upstreamApi) entry.upstreamApi = m.upstreamApi;
        if (m.bridgedHost) entry.bridgedHost = m.bridgedHost;
        if (m.needsSignIn) {
          entry.needsSignIn = true;
          const row = isOpenRouterModel(m.id) ? 'OpenRouter' : PROVIDER_LABELS[m.bridged] || m.bridged;
          entry.signInMessage = m.signInReason === 'no_key' ? `No API key for ${row}: Models › Providers › ${row}.`
            : `Not signed in to ${row}: Models › Providers › ${row}.`;
        }
      }
      if (custom === 'plugin' && withSecrets && !brokerEnabled()) {
        if (!missing) missing = missingSecretsByIdLc();
        const keys = missing.get(m.id.toLowerCase());
        if (keys && keys.length) entry.secretsMissing = [...keys];
      }
      if (JSON.stringify(harnessesOf(entry)) !== JSON.stringify(harnesses)) entry.harnesses = harnesses;
      models.push(entry);
    }
    try { await warmAuth(); } catch {}
    let prefs = { engine: 'claude', slots: {}, refusals: {} };
    try { prefs = askPrefs(models) || prefs; } catch {}
    const slots = prefs.slots || {};
    const refusals = prefs.refusals && typeof prefs.refusals === 'object' ? prefs.refusals : {};
    const byEngine = Object.fromEntries(ASK_ENGINES.map((e) => [e, refusals[e] ? null : pickDefault(models, e, slots[e] || null)]));
    const notReady = {};
    const setupDocs = {};
    for (const e of ASK_ENGINES) {
      const why = notInstalled(e);
      if (!why) continue;
      notReady[e] = why;
      setupDocs[e] = engineSetupDocs(e);
    }
    const want = ASK_ENGINES.includes(prefs.engine) ? prefs.engine : 'claude';
    const usable = (e) => (!!byEngine[e] || !!refusals[e]) && !notReady[e];
    const askEngine = usable(want) ? want : ASK_ENGINES.find(usable) || (byEngine[want] ? want : 'claude');
    return { models, efforts: [...EFFORTS], default: byEngine[askEngine], defaults: byEngine, askEngine,
      ...(Object.keys(refusals).length ? { refusals } : {}),
      ...(Object.keys(notReady).length ? { notReady, setupDocs } : {}),
      ...(unavailable.length ? { unavailable } : {}) };
  }

  async function validateModelEffort(model, effort, { engine = null } = {}) {
    if (typeof model !== 'string' || !model.trim()) return { ok: false, error: 'model is required' };
    if (typeof effort !== 'string' || !effort.trim()) return { ok: false, error: 'effort is required' };
    const id = model.trim();
    const { models } = await askCatalog({ withSecrets: false });
    const entry = models.find((m) => m.id.toLowerCase() === id.toLowerCase());
    if (!entry) return { ok: false, error: `unknown model "${id}"` };
    const e = effort.trim();
    if (!entry.efforts.includes(e) && !(engine && effortsOn(entry, engine).includes(e))) return { ok: false, error: `effort "${e}" is not available for model "${entry.id}"` };
    const own = entry.engine || 'claude';
    if (engine && !runsOn(entry, engine)) return { ok: false, error: `this chat runs on ${ENGINE_LABEL[engine]}; switch it to ${ENGINE_LABEL[own]} from the Chat model picker first` };
    return { ok: true, model: entry.id, effort: e };
  }

  async function eventPick(thread, lockedEngine = null) {
    const mv = await validateModelEffort(thread && thread.model, thread && thread.effort, { engine: lockedEngine });
    if (mv.ok) return mv;
    const cat = await askCatalog({ withSecrets: false });
    const d = lockedEngine ? cat.defaults[lockedEngine] : cat.default;
    if (!d) return null;
    const from = thread && typeof thread.model === 'string' ? thread.model : '';
    return { ok: true, ...d, ...(from ? { fallback: { from, engine: lockedEngine } } : {}) };
  }

  return { askCatalog, validateModelEffort, eventPick };
}

export function eventFallbackNotice({ fallback, model, effort }) {
  if (!fallback) return null;
  const on = fallback.engine ? `${ENGINE_LABEL[fallback.engine]}'s default, ${model} (${effort})` : `${model} (${effort})`;
  return fallback.from.toLowerCase() === String(model).toLowerCase()
    ? `This chat's effort is not available for ${fallback.from} any more, so this reply uses ${on}.`
    : `This chat's model ${fallback.from} is not available any more, so this reply uses ${on}.`;
}

const bound = createAskModels();
export const askCatalog = bound.askCatalog;
export const validateModelEffort = bound.validateModelEffort;
export const askEventPick = bound.eventPick;
