import { getDb, prepare, tx } from './db.mjs';
import { projectKey, PROJECT_KEY_RE } from './store.mjs';
import { AUTO_WORKFLOW_ID, capabilitiesOf } from './graph/builtin-workflows.mjs';
import { loadAgentRegistry, registryToSteps } from './agent-registry.mjs';
import { EFFORTS, ALL_EFFORTS, MODEL_ENGINES, COPILOT_MODEL_PREFIX, prepareModelEnv, withTierModelEnv, withProviderModesOff, PROVIDER_MODE_ENV_KEYS, isSubagentModelValue, subagentModelIssue, BRIDGE_ROUTING_KEYS, bridgeExcludedTools, isTranslatedApi } from './model-env.mjs';
import { findBridgedEntry, providerReadiness } from './bridge/registry.mjs';
import { engineLabel, MODEL_ENGINE_NAMES } from '../shared/engine-switch.mjs';
import { normaliseTags } from '../shared/run-tags.mjs';
import { isObj } from '../shared/is.mjs';
import { cleanPick, pickEngine } from '../shared/graph/role-slots.mjs';
import { ROLE_KEY_RE } from '../shared/graph/role-review-step.mjs';
import { connectionOf, harnessesOf, runsOn, harnessesLabel, effortsOn, pickEffortsOn } from '../shared/connections.mjs';
import { bridgeBaseUrl, bridgeSecret } from './bridge/server.mjs';
import { copilotBlockHost } from './ghe-host.mjs';
import { resolveSettingsSecretSync, settingsSecretField, settingsVaultState } from './secrets/settings-resolver.mjs';
import { providerConfig, listGlobalModels, addGlobalModel, removeGlobalModel, hideBuiltinModels, hideBuiltinEngines, readSettings, settingsToChange, memoryDefragModel, setMemoryDefragModel, modelRolesSetting, assertDesignModelsInput } from './settings.mjs';
const readSettingsHideStored = () => { const s = readSettings(); return typeof s.hideBuiltinModels === 'boolean' || s.hideBuiltinModelsChosen === true; };
import { listPluginModels, allPluginModels, flattenPluginModelEnv } from './plugin-models.mjs';
import { brokerEnabled } from './broker-client.mjs';
import { policyCatalogModels, teamDefault, cachedFieldsFor } from './policy/cache.mjs';
import { CLAUDE_BUILTINS } from '../shared/builtin-models.mjs';
import { PREDEFINED_LIST_PRICES, CODEX_PRICES, codexCachedRate } from './list-prices.mjs';
import { CODEX_BUILTIN_MODELS, codexBuiltinModels, codexModelLabel } from './codex-catalog.mjs';
import { validateNightPatch } from './night/config.mjs';
import { normalizeProjectActions, EMPTY_PROJECT_ACTIONS } from './actions/model.mjs';
import { setCascadeModelOwnerReader, stepSlotLayers } from './settings-cascade.mjs';
import { parseJsonOr } from './json-file.mjs';
import { projectRoles, setRoleModelOwnerReader, setRoleAuthReader, setRoleModelLabelReader, setRoleCatalogReader, stepRolePick } from './model-roles.mjs';

export function agentSteps() {
  return registryToSteps(loadAgentRegistry());
}

const stepKeys = () => new Set(agentSteps().map((s) => s.key));

export { EFFORTS };

export const PREDEFINED_MODELS = CLAUDE_BUILTINS.map(({ id, label, efforts }) => ({ id, label, efforts }));

export { codexModelLabel, CODEX_BUILTIN_MODELS, codexBuiltinModels };
const COPILOT_MODEL_LABELS = [
  ['claude-sonnet-5.5', 'Claude Sonnet 5.5'], ['claude-sonnet-5', 'Claude Sonnet 5'], ['claude-fable-5.1', 'Claude Fable 5.1'],
  ['claude-fable-5', 'Claude Fable 5'], ['claude-opus-5.5', 'Claude Opus 5.5'], ['claude-opus-5', 'Claude Opus 5'],
  ['claude-opus-4.8', 'Claude Opus 4.8'], ['claude-opus-4.8-fast', 'Claude Opus 4.8 Fast'], ['claude-sonnet-4.6', 'Claude Sonnet 4.6'],
  ['claude-haiku-5.5', 'Claude Haiku 5.5'], ['claude-haiku-4.5', 'Claude Haiku 4.5'],
  ['gpt-6.1-sol', 'GPT-6.1 Sol'], ['gpt-6-sol', 'GPT-6 Sol'], ['gpt-6-luna', 'GPT-6 Luna'], ['gpt-6-astra', 'GPT-6 Astra'],
  ['gpt-5.6-sol', 'GPT-5.6 Sol'], ['gpt-5.6-terra', 'GPT-5.6 Terra'], ['gpt-5.6-luna', 'GPT-5.6 Luna'], ['gpt-5.5', 'GPT-5.5'],
  ['gpt-5.4', 'GPT-5.4'], ['gpt-5.4-mini', 'GPT-5.4 Mini'], ['gpt-5.3-codex', 'GPT-5.3 Codex'], ['gpt-5-mini', 'GPT-5 Mini'],
  ['mai-code-1.1-flash', 'MAI Code 1.1 Flash'], ['gemini-4-argon', 'Gemini 4 Argon'], ['gemini-3.8-flash', 'Gemini 3.8 Flash'],
  ['gemini-3.7-flash', 'Gemini 3.7 Flash'], ['grok-4.7', 'Grok 4.7'], ['grok-4.6', 'Grok 4.6'], ['grok-4.5', 'Grok 4.5'], ['kimi-k3', 'Kimi K3'],
];
export const COPILOT_BUILTIN_MODELS = Object.freeze(COPILOT_MODEL_LABELS.map(([id, label]) => Object.freeze({
  id: `${COPILOT_MODEL_PREFIX}${id}`, label, efforts: Object.freeze(['low', 'medium', 'high']),
})));
const engineTag = (m) => (m && MODEL_ENGINES.includes(m.engine) ? m.engine : 'claude');
const CLAUDE_ID_RE = /^(claude-|opus|sonnet|haiku|fable)[^/]*$/i;
const isBareClaudeId = (id) => CLAUDE_ID_RE.test(id) && !/-(?:none|low|medium|high|xhigh|max)$/i.test(id);

function defaultConfig() {
  return { steps: {}, customModels: [] };
}

function sanitizeSteps(steps) {
  const out = {};
  const keys = stepKeys();
  for (const [k, v] of Object.entries(steps || {})) {
    if (!keys.has(k) || !v || typeof v !== 'object') continue;
    const sel = cleanNodeSel(v);
    if (sel) out[k] = sel;
  }
  return out;
}

function sanitizeCustom(list) {
  const seen = new Set(PREDEFINED_MODELS.map((m) => m.id.toLowerCase()));
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || typeof e !== 'object') continue;
    const id = typeof e.id === 'string' ? e.id.trim() : '';
    if (!id || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    out.push({ id, label: (typeof e.label === 'string' && e.label.trim()) || id });
  }
  return out;
}

const parseJson = (text, fallback) => parseJsonOr(text, fallback, { accept: 'object' });

export function readConfigRow(key) {
  getDb();
  return prepare(
    'SELECT steps, custom_models, active_workflow_id, extra, human_in_loop FROM project_config WHERE project_key = ?'
  ).get(key) || null;
}

function readRaw(projectDir) {
  const row = readConfigRow(projectKey(projectDir));
  if (!row) return defaultConfig();
  return {
    steps: sanitizeSteps(parseJson(row.steps, {})),
    customModels: sanitizeCustom(parseJson(row.custom_models, [])),
  };
}

export async function readConfig(projectDir) {
  return readRaw(projectDir);
}

export function builtinsHidden({ projectDir = null } = {}) {
  const teamHide = projectDir ? teamDefault(projectDir, 'models.hideBuiltins') : undefined;
  const claude = readSettingsHideStored() ? hideBuiltinModels() : (teamHide === true || hideBuiltinModels());
  const engines = hideBuiltinEngines();
  return { claude, codex: engines.codex === true, copilot: engines.copilot === true };
}

// Why: Env values can hold keys and this list goes to the browser: say only that env is set, never its values.
function composeCatalog(projectCustom = [], { projectDir = null } = {}) {
  const globals = listGlobalModels();
  const globalByIdLc = new Map(globals.map((m) => [m.id.toLowerCase(), m]));
  const plugins = listPluginModels();
  const pluginByIdLc = new Map(plugins.map((m) => [m.id.toLowerCase(), m]));
  const policyModels = policyCatalogModels();
  const policyByIdLc = new Map(policyModels.map((m) => [m.id.toLowerCase(), m]));
  const flagged = costUnreliableModelIds();
  const out = [];
  const seen = new Set();
  const unreliable = (lc) => (flagged.has(lc) ? { costUnreliable: true } : {});
  const routedOf = (env) => !!(env && 'ANTHROPIC_BASE_URL' in env);
  const hides = builtinsHidden({ projectDir });
  const hidden = hides.claude ? { hidden: true } : {};
  const copilotHidden = hides.copilot ? { hidden: true } : {};
  const readiness = new Map();
  let tenant;
  const copilotTenant = () => {
    if (tenant === undefined) {
      const h = brokerEnabled() ? null : copilotBlockHost(providerConfig('copilot'));
      tenant = h && h !== 'github.com' ? h : null;
    }
    return tenant;
  };
  const bridgeShape = (m) => {
    if (!m.upstream) return {};
    const p = m.upstream.provider;
    const key = `${p}\n${m.upstream.apiKey || ''}\n${m.upstream.baseUrl || ''}\n${settingsVaultState().generation}`;
    if (!readiness.has(key)) readiness.set(key, providerReadiness(m.upstream));
    const r = readiness.get(key);
    const host = p === 'copilot' ? copilotTenant() : null;
    return {
      connection: connectionOf(host ? { ...m, bridgedHost: host } : m),
      bridged: p, upstreamApi: m.upstream.api, upstreamModel: m.upstream.model, ...(host ? { bridgedHost: host } : {}),
      needsSignIn: !r.ok, ...(r.ok ? {} : { signInReason: r.reason }),
      ...(m.upstream.capabilities ? { capabilities: { ...m.upstream.capabilities } } : {}),
    };
  };
  const routedOrBridged = (m) => routedOf(m.env) || !!m.upstream;
  const pluginShape = (id, m, lc) => ({
    id, label: m.label, efforts: [...m.efforts], engine: engineTag(m), custom: 'plugin', plugin: m.plugin,
    hasEnv: !!m.env, routed: routedOrBridged(m), ...unreliable(lc), ...bridgeShape(m),
  });
  for (const m of PREDEFINED_MODELS) {
    const lc = m.id.toLowerCase();
    const shadow = globalByIdLc.get(lc);
    const pshadow = pluginByIdLc.get(lc);
    out.push(shadow
      ? { id: m.id, label: shadow.label, efforts: [...shadow.efforts], engine: engineTag(shadow), custom: 'global', hasEnv: !!shadow.env, routed: routedOrBridged(shadow), ...unreliable(lc), ...bridgeShape(shadow) }
      : pshadow
        ? pluginShape(m.id, pshadow, lc)
        : { ...m, engine: 'claude', custom: false, hasEnv: false, routed: false, ...hidden });
    seen.add(lc);
  }
  for (const m of codexBuiltinModels()) {
    const lc = m.id.toLowerCase();
    if (seen.has(lc) || policyByIdLc.has(lc)) continue;
    const shadow = globalByIdLc.get(lc);
    const pshadow = pluginByIdLc.get(lc);
    const rowHidden = hides.codex || m.cacheHidden ? { hidden: true } : {};
    const caps = m.contextWindow ? { capabilities: { maxPromptTokens: m.contextWindow } } : {};
    out.push(shadow
      ? { id: m.id, label: shadow.label, efforts: [...shadow.efforts], engine: engineTag(shadow), custom: 'global', hasEnv: !!shadow.env, routed: routedOrBridged(shadow), ...unreliable(lc), ...bridgeShape(shadow) }
      : pshadow ? pluginShape(m.id, pshadow, lc)
        : { id: m.id, label: m.label, efforts: [...m.efforts], engine: 'codex', builtin: true, custom: false, hasEnv: false, routed: false, ...caps, ...rowHidden });
    seen.add(lc);
  }
  for (const m of COPILOT_BUILTIN_MODELS) {
    const lc = m.id.toLowerCase();
    if (seen.has(lc) || policyByIdLc.has(lc)) continue;
    const shadow = globalByIdLc.get(lc);
    const pshadow = pluginByIdLc.get(lc);
    out.push(shadow
      ? { id: m.id, label: shadow.label, efforts: [...shadow.efforts], engine: engineTag(shadow), custom: 'global', hasEnv: !!shadow.env, routed: routedOrBridged(shadow), ...unreliable(lc), ...bridgeShape(shadow) }
      : pshadow ? pluginShape(m.id, pshadow, lc)
        : { id: m.id, label: m.label, efforts: [...m.efforts], engine: 'copilot', builtin: true, custom: false, hasEnv: false, routed: false, ...copilotHidden });
    seen.add(lc);
  }
  for (const m of globals) {
    const lc = m.id.toLowerCase();
    if (seen.has(lc)) continue;
    seen.add(lc);
    out.push({ id: m.id, label: m.label, efforts: [...m.efforts], engine: engineTag(m), custom: 'global', hasEnv: !!m.env, routed: routedOrBridged(m), ...unreliable(lc), ...bridgeShape(m) });
  }
  for (const m of plugins) {
    const lc = m.id.toLowerCase();
    if (seen.has(lc)) continue;
    seen.add(lc);
    out.push(pluginShape(m.id, m, lc));
  }
  for (const m of policyModels) {
    const lc = m.id.toLowerCase();
    if (seen.has(lc)) continue;
    seen.add(lc);
    out.push({ id: m.id, label: m.label, efforts: [...m.efforts], engine: engineTag(m), custom: 'policy', policy: m.home,
      hasEnv: !!m.env, routed: routedOrBridged(m), ...unreliable(lc), ...bridgeShape(m) });
  }
  for (const m of projectCustom) {
    if (seen.has(m.id.toLowerCase())) continue;
    seen.add(m.id.toLowerCase());
    out.push({ id: m.id, label: m.label, efforts: [...EFFORTS], engine: 'claude', custom: 'project', hasEnv: false, routed: false });
  }
  for (const r of out) {
    if (!r.connection) r.connection = connectionOf({ engine: r.engine, routed: r.routed });
    r.harnesses = [...harnessesOf({ connection: r.connection })];
  }
  return out;
}

export function modelHasBaseUrlRouting(modelId) {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (!id) return false;
  // Why: The broker signs in for every model, so a signed-out CLI must not stop a run.
  if (typeof process.env.WORCA_BROKER_URL === 'string' && process.env.WORCA_BROKER_URL.trim()) return true;
  const lc = id.toLowerCase();
  const entry = listGlobalModels().find((m) => m.id.toLowerCase() === lc);
  if (entry) return !!entry.upstream || !!(entry.env && 'ANTHROPIC_BASE_URL' in entry.env);
  const pm = listPluginModels().find((m) => m.id.toLowerCase() === lc);
  if (pm) return !!pm.upstream || !!(pm.env && 'ANTHROPIC_BASE_URL' in pm.env);
  return !!findBridgedEntry(id);
}

export function bridgedModelInfo(modelId) {
  const e = findBridgedEntry(modelId);
  if (!e) return null;
  const r = providerReadiness(e.upstream);
  return {
    id: e.id, provider: e.upstream.provider, api: e.upstream.api, upstreamModel: e.upstream.model,
    excludeTools: bridgeExcludedTools(e.upstream),
    ready: r.ok, ...(r.ok ? {} : { reason: r.reason, message: r.message }),
  };
}

export function costUnreliableModelIds() {
  try {
    getDb();
    return new Set(prepare('SELECT model_id FROM model_cost_flags').all()
      .map((r) => String(r.model_id).toLowerCase()));
  } catch {
    return new Set();
  }
}

export function observeModelCost(modelId, costUsd, usage, costCfg = undefined) {
  if (!modelHasBaseUrlRouting(modelId)) return null;
  if (costCfg !== undefined ? costCfg : modelCostConfig(modelId)) {
    try { prepare('DELETE FROM model_cost_flags WHERE model_id = ?').run(String(modelId).trim()); } catch {}
    return null;
  }
  const u = usage && typeof usage === 'object' ? usage : {};
  const tokens = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']
    .reduce((n, k) => n + (Number(u[k]) || 0), 0);
  const id = String(modelId).trim();
  getDb();
  if (Number.isFinite(costUsd) && costUsd > 0) {
    const cleared = prepare('DELETE FROM model_cost_flags WHERE model_id = ?').run(id).changes > 0;
    return cleared ? 'cleared' : null;
  }
  if (tokens > 0) {
    prepare(`
      INSERT INTO model_cost_flags (model_id, flagged_at) VALUES (?, ?)
      ON CONFLICT(model_id) DO NOTHING
    `).run(id, new Date().toISOString());
    return 'flagged';
  }
  return null;
}

export function modelCostConfig(modelId) {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (!id) return null;
  const lc = id.toLowerCase();
  const entry = listGlobalModels().find((m) => m.id.toLowerCase() === lc);
  if (entry) return entry.cost ?? null;
  const pm = listPluginModels().find((m) => m.id.toLowerCase() === lc);
  return pm?.cost ?? null;
}

function usageTokens(u) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const pick = (snake, camel) => (u[snake] != null ? num(u[snake]) : num(u[camel]));
  const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
  return {
    input: pick('input_tokens', 'input'),
    output: pick('output_tokens', 'output'),
    cacheRead: pick('cache_read_input_tokens', 'cacheRead'),
    cacheWrite: pick('cache_creation_input_tokens', 'cacheCreation'),
    eph1h: cc ? num(cc.ephemeral_1h_input_tokens) : 0,
    eph5m: cc ? num(cc.ephemeral_5m_input_tokens) : 0,
  };
}

export function isPriceableUsage(usage) {
  if (!usage || typeof usage !== 'object') return false;
  return ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens',
    'cache_creation', 'input', 'output', 'cacheRead', 'cacheCreation'].some((k) => usage[k] != null);
}

export function estimateCost(usage, perMtok) {
  if (!perMtok || typeof perMtok !== 'object') return 0;
  const u = usage && typeof usage === 'object' ? usage : {};
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const rate = (k) => num(perMtok[k]);
  const t = usageTokens(u);
  const cacheWriteCost = (t.eph1h || t.eph5m)
    ? (t.eph5m * rate('cacheWrite')
        + t.eph1h * (perMtok.cacheWrite1h != null ? rate('cacheWrite1h') : rate('cacheWrite'))) / 1e6
    : t.cacheWrite * rate('cacheWrite') / 1e6;
  return (
    t.input * rate('input')
    + t.output * rate('output')
    + t.cacheRead * rate('cacheRead')
  ) / 1e6 + cacheWriteCost;
}

export function resolveModelCost(modelId, cliCostUsd, usage, costCfg = undefined) {
  const cost = costCfg !== undefined ? costCfg : modelCostConfig(modelId);
  if (!cost) return cliCostUsd;
  if (cost.free) return 0;
  if (cost.perMtok) return isPriceableUsage(usage) ? estimateCost(usage, cost.perMtok) : NaN;
  return cliCostUsd;
}

export { PREDEFINED_LIST_PRICES };

const FREE_RATES = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 });

export function liveCostRates(modelId) {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (!id) return null;
  let cfg = null;
  try { cfg = modelCostConfig(id); } catch { cfg = null; }
  if (cfg && cfg.free === true) return FREE_RATES;
  if (cfg && cfg.perMtok && typeof cfg.perMtok === 'object') return cfg.perMtok;
  return listCostRates(id);
}

export function listCostRates(modelId) {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (!id) return null;
  const base = id.toLowerCase().replace(/\[1m\]$/, '').replace(/-\d{8}$/, '');
  if (PREDEFINED_LIST_PRICES[base]) return PREDEFINED_LIST_PRICES[base];
  const lc = id.toLowerCase();
  const cx = Object.hasOwn(CODEX_PRICES, lc) ? CODEX_PRICES[lc] : null;
  return cx ? { input: cx[0], output: cx[1], cacheRead: codexCachedRate(cx), cacheWrite: cx[0], cacheWrite1h: cx[0] } : null;
}

export async function listModels(projectDir) {
  if (!projectDir) return composeCatalog([]);
  const { customModels } = readRaw(projectDir);
  return composeCatalog(customModels, { projectDir });
}

export function listModelsNow() { return composeCatalog([]); }

function resolveModelEnvRef(value, key) {
  try { return resolveSettingsSecretSync(value, settingsSecretField('models', 'env', key)); } catch { return ''; }
}

export function resolveModelEnv(modelId, { tag } = {}) {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (!id) return undefined;
  const lc = id.toLowerCase();
  let rawEnv;
  let who;
  let canonicalId = id;
  const entry = listGlobalModels().find((m) => m.id.toLowerCase() === lc);
  const bridged = findBridgedEntry(id);
  if (bridged) {
    const ready = providerReadiness(bridged.upstream);
    if (!ready.ok) {
      const err = new Error(ready.message);
      err.errorClass = 'auth';
      err.bridgeReason = ready.reason;
      err.bridgeProvider = bridged.upstream.provider;
      throw err;
    }
    const base = bridged.source === 'global' && entry ? entry : null;
    const { env: extra, dropped } = prepareModelEnv(base && base.env ? base.env : {}, process.env, { resolveRef: resolveModelEnvRef });
    for (const k of dropped) {
      console.warn(`[worca] model ${JSON.stringify(bridged.id)}: dropping env key ${JSON.stringify(k)} (reserved or unresolvable \${VAR} ref)`);
    }
    for (const k of [...BRIDGE_ROUTING_KEYS, ...PROVIDER_MODE_ENV_KEYS]) delete extra[k];
    const env = {
      ...extra,
      ANTHROPIC_BASE_URL: bridgeBaseUrl(bridged.id, { tag }),
      ANTHROPIC_AUTH_TOKEN: bridgeSecret(),
      ANTHROPIC_MODEL: bridged.id,
    };
    if (isTranslatedApi(bridged.upstream.api) && !('ENABLE_TOOL_SEARCH' in env)) env.ENABLE_TOOL_SEARCH = 'true';
    const caps = bridged.upstream.capabilities || {};
    if (caps.maxPromptTokens && !('CLAUDE_CODE_MAX_CONTEXT_TOKENS' in env)) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(caps.maxPromptTokens);
    if (caps.maxOutputTokens && !('CLAUDE_CODE_MAX_OUTPUT_TOKENS' in env)) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(caps.maxOutputTokens);
    return withProviderModesOff(withTierModelEnv(env, bridged.id));
  }
  if (entry && entry.env) {
    rawEnv = entry.env;
    who = JSON.stringify(entry.id);
    canonicalId = entry.id;
  } else if (!entry) {
    const pm = listPluginModels().find((m) => m.id.toLowerCase() === lc);
    if (pm && pm.env) {
      const { env, droppedSecrets } = flattenPluginModelEnv(pm, { withSecrets: !brokerEnabled() });
      for (const d of droppedSecrets) {
        console.warn(`[worca] plugin "${pm.plugin}" model ${JSON.stringify(pm.id)}: dropping env ${d}; set it in the plugin's Model secrets`);
      }
      rawEnv = env;
      who = `${JSON.stringify(pm.id)} (plugin "${pm.plugin}")`;
      canonicalId = pm.id;
    } else if (!pm) {
      const tm = policyCatalogModels().find((m) => m.id.toLowerCase() === lc);
      if (tm && tm.env) {
        rawEnv = tm.env;
        who = `${JSON.stringify(tm.id)} (team policy ${tm.home})`;
        canonicalId = tm.id;
      }
    }
  }
  if (!rawEnv) return undefined;
  // Why: Only the user's own entry may read the vault: a plugin or team
  // policy could else name and take the person's keys.
  const fromUser = !!(entry && rawEnv === entry.env);
  const { env, dropped } = prepareModelEnv(rawEnv, process.env, fromUser ? { resolveRef: resolveModelEnvRef } : {});
  for (const k of dropped) {
    console.warn(`[worca] model ${who}: dropping env key ${JSON.stringify(k)} (reserved or unresolvable \${VAR} ref)`);
  }
  if (!Object.keys(env).length) return undefined;
  // Why: With a cloud switch left on, the CLI ignores the base URL and sends
  // the work to that cloud instead of this endpoint.
  return withProviderModesOff(withTierModelEnv(env, canonicalId));
}

function catalogEngineRows(projectDir = null) {
  const row = (m, engine = engineTag(m)) => { const connection = connectionOf({ ...m, engine }); return { id: m.id, engine, connection, harnesses: harnessesOf({ connection }), label: m.label || m.name || m.id }; };
  return [
    ...listGlobalModels().map((m) => row(m)),
    ...listPluginModels().map((m) => row(m)),
    ...PREDEFINED_MODELS.map((m) => row(m, 'claude')),
    ...policyCatalogModels().map((m) => row(m)),
    ...codexBuiltinModels().map((m) => row(m, 'codex')),
    ...COPILOT_BUILTIN_MODELS.map((m) => row(m, 'copilot')),
    ...(projectDir ? readRaw(projectDir).customModels.map((m) => row(m, 'claude')) : []),
  ];
}

function catalogRowOf(modelId, projectDir = null) {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (!id) return null;
  const lc = id.toLowerCase();
  return catalogEngineRows(projectDir).find((r) => r.id.toLowerCase() === lc) || null;
}

export function modelLabelOf(modelId, { projectDir = null } = {}) {
  return catalogRowOf(modelId, projectDir)?.label || String(modelId ?? '');
}

export function enginesOfModel(modelId, { projectDir = null } = {}) {
  const hit = catalogRowOf(modelId, projectDir);
  if (hit) return hit.harnesses;
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  return id && isBareClaudeId(id) ? ['claude'] : null;
}

export function modelConnection(modelId, { projectDir = null } = {}) {
  const hit = catalogRowOf(modelId, projectDir);
  if (hit) return hit.connection;
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  return id && isBareClaudeId(id) ? { kind: 'signin', engine: 'claude' } : null;
}

export function modelRunsOn(modelId, engine, { projectDir = null } = {}) {
  const harnesses = enginesOfModel(modelId, { projectDir });
  return harnesses ? harnesses.includes(engine || 'claude') : null;
}

export function engineOfModel(modelId, { projectDir = null } = {}) {
  const harnesses = enginesOfModel(modelId, { projectDir });
  return harnesses ? harnesses[0] : null;
}

setCascadeModelOwnerReader((id, { projectDir = null } = {}) => enginesOfModel(id, { projectDir }));
setRoleModelOwnerReader((id) => enginesOfModel(id));
setRoleCatalogReader((id, engine) => catalogHasModel(id, { engine }));
setRoleAuthReader(() => (roleAuthMemo && Date.now() - roleAuthMemo.at < ROLE_AUTH_TTL_MS ? roleAuthMemo.state : 'unknown'));
setRoleModelLabelReader((id) => modelLabelOf(id));

export function foreignRunModel(model, engine, projectDir = null) {
  const id = typeof model === 'string' ? model.trim() : '';
  const harnesses = id ? enginesOfModel(id, { projectDir }) : null;
  if (!harnesses || harnesses.includes(engine)) return null;
  return `model "${id}" runs on ${harnesses.join(' or ')}, not on ${engine}; pick a model ${engine} can run, or start the run with --engine ${harnesses[0]}`;
}

export function catalogHasModel(modelId, { engine, projectDir = null } = {}) {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (!id) return false;
  const effective = catalogRowOf(id, projectDir);
  return !!effective && (!engine || effective.harnesses.includes(engine));
}

export function modelForEngine(modelId, engine = 'claude', { projectDir = null } = {}) {
  if (typeof modelId !== 'string' || !modelId.trim()) return undefined;
  return modelRunsOn(modelId, engine, { projectDir }) === false ? undefined : modelId;
}

export async function assertSlotModels(items, { projectDir = '', pending = [] } = {}) {
  const list = (Array.isArray(items) ? items : []).filter((item) => item?.value?.model);
  if (!list.length) return;
  const models = await listModels(projectDir || '');
  for (const { id, engine, value } of list) {
    const bad = (message) => Object.assign(new Error(`${id}: ${message}`), { status: 400 });
    const lc = value.model.toLowerCase();
    const hit = models.find((model) => model?.id?.toLowerCase() === lc)
      || (Array.isArray(pending) ? pending.find((p) => p?.id?.toLowerCase() === lc) : null);
    if (!hit) throw bad(`unknown model "${value.model}"; add it to the catalog first`);
    if (!runsOn(hit, engine)) throw bad(`"${hit.id}" runs on ${harnessesLabel(hit)}; this slot picks a model ${engineLabel(engine)} can run`);
    const offered = effortsOn(hit, engine);
    if (value.effort && models.includes(hit) && offered.length && !offered.includes(value.effort)) throw bad(`${hit.id} does not offer effort "${value.effort}" on ${engineLabel(engine)}`);
  }
}

export async function assertDesignModelsSlots(input) {
  const patch = assertDesignModelsInput(input);
  const items = [];
  for (const [engine, roles] of Object.entries(patch)) for (const [role, value] of Object.entries(roles)) if (value) items.push({ id: `designModels.${engine}.${role}`, engine, value });
  await assertSlotModels(items);
}

export function stepSlotDefaults(engine = 'claude', { projectDir = null, workspace = false } = {}) {
  const eng = MODEL_ENGINES.includes(engine) ? engine : 'claude'; const out = {};
  for (const { key } of agentSteps()) {
    const layers = stepSlotLayers(eng, key, projectDir ? { projectDir, workspace } : { workspace });
    if (!layers) continue;
    const pick = eng === 'claude' ? (layers.user !== undefined ? ['user', layers.user] : layers.team !== undefined ? ['team', layers.team] : null)
      : (!workspace && layers.project !== undefined ? ['project', layers.project] : layers.user !== undefined ? ['user', layers.user] : null);
    if (pick) out[key] = { ...pick[1], source: pick[0] };
  }
  return out;
}
export const ROLE_AUTH_TTL_MS = 60_000;
let roleAuthMemo = null;
async function roleClaudeAuth(now = Date.now()) {
  if (roleAuthMemo && now - roleAuthMemo.at < ROLE_AUTH_TTL_MS) return roleAuthMemo.state;
  const state = (await import('./preflight.mjs').then((m) => m.probeClaudeAuth()).catch(() => ({ state: 'unknown' })))?.state || 'unknown';
  roleAuthMemo = { state, at: now };
  return state;
}
export const claudeAuthForRoles = roleClaudeAuth;
export function _resetRoleAuthForTests() { roleAuthMemo = null; }
export function _setRoleAuthForTests(state, at = Date.now()) { roleAuthMemo = { state, at }; }
export async function projectRolesFor(engine, projectDir, deps = {}) {
  const user = deps.user ?? modelRolesSetting();
  let team = deps.team !== undefined ? deps.team : (projectDir ? cachedFieldsFor(projectDir)['models.roles'] || null : null);
  if (!team) return { roles: user, unmapped: [] };
  const { checkTeamSetup } = await import('./setup/team-file.mjs');
  const checked = checkTeamSetup({ schema: 1, fields: { 'models.roles': team } });
  if (!checked.ok || !checked.doc.fields['models.roles']) {
    (deps.log ?? console.warn)(`[policy] models.roles for ${projectDir || 'this run'} not applied: ${checked.ok ? 'the value is not valid' : checked.error}`);
    return { roles: user, unmapped: [] };
  }
  team = checked.doc.fields['models.roles'];
  const catalog = deps.catalog ?? await listModels(projectDir);
  const claudeAuth = deps.claudeAuth ?? await roleClaudeAuth();
  return projectRoles(engine, { user, team, catalog, claudeAuth });
}
export async function resolveStepModels(projectDir, fallbackModel, engine = 'claude') {
  const eng = MODEL_ENGINES.includes(engine) ? engine : 'claude'; const cfg = readRaw(projectDir);
  const slots = stepSlotDefaults(eng, { projectDir });
  const fallback = modelForEngine(fallbackModel || undefined, eng, { projectDir });
  const { roles } = await projectRolesFor(eng, projectDir);
  const out = {};
  for (const { key, label } of agentSteps()) {
    const own = cfg.steps[key] || {};
    const sel = own.model || own.effort ? own : (slots[key] || {});
    const pick = !sel.model && !sel.effort && !fallback ? stepRolePick(eng, { key, name: label }, { roles }) : null;
    const role = pick && pick.kind !== 'cli-decides' ? pick : null;
    const roleModel = role ? modelForEngine(role.model, eng, { projectDir }) : undefined;
    out[key] = { model: modelForEngine(sel.model || undefined, eng, { projectDir }) || fallback || roleModel || undefined, effort: sel.effort || (roleModel ? role.effort : undefined) };
  }
  return out;
}

const SLOT_SOURCE_TEXT = Object.freeze({ project: 'project settings', user: 'your settings', team: 'the team policy' });
export function slotSourceLines(engine, nodes, slots) {
  const out = [];
  for (const nc of Object.values(nodes || {})) {
    if (!nc || nc.kind !== 'agent' || !nc.model) continue;
    const role = nc.authoredKey || nc.key;
    const s = slots && slots[role];
    if (!s || s.model !== nc.model) continue;
    out.push(`${engine} model "${nc.model}" for ${role} from ${SLOT_SOURCE_TEXT[s.source] || s.source} (models.${engine}.steps.${role})`);
  }
  return out;
}

function writeLegacy(key, cfg) {
  const stepsJson = JSON.stringify(cfg.steps || {});
  const customJson = JSON.stringify(cfg.customModels || []);
  tx(() => {
    prepare(`
      INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra)
      VALUES (?, ?, ?, NULL, '{}')
      ON CONFLICT(project_key) DO UPDATE SET steps = excluded.steps, custom_models = excluded.custom_models
    `).run(key, stepsJson, customJson);
  });
}

function inheritOr(next, prev) {
  if (typeof next === 'boolean') return next;
  if (next === null) return undefined;
  return typeof prev === 'boolean' ? prev : undefined;
}

function inheritOrSubagentModel(next, prev) {
  if (isSubagentModelValue(next)) return next;
  if (next === null || next === '') return undefined;
  return isSubagentModelValue(prev) ? prev : undefined;
}

export async function setStep(projectDir, step, selection = {}) {
  if (!stepKeys().has(step)) throw new Error(`unknown step "${step}"`);
  const model = typeof selection.model === 'string' ? selection.model.trim() : '';
  const effort = typeof selection.effort === 'string' ? selection.effort.trim() : '';

  const models = await listModels(projectDir);
  const cfg = readRaw(projectDir);
  const prev = cfg.steps[step] || {};
  const engine = writtenEngine(selection.engine, { model, effort, prevModel: prev.model, prevEngine: prev.engine, prevEffort: prev.effort, models });
  if (!engine) assertCatalogPick(model, effort, models, null, { kept: { model: prev.model, effort: prev.effort } });

  {
    const issue = subagentModelIssue(selection.subagentModel);
    if (issue) throw new Error(issue);
  }

  const key = projectKey(projectDir);
  const fanOut = inheritOr(selection.fanOut, prev.fanOut);
  const askQuestions = inheritOr(selection.askQuestions, prev.askQuestions);
  const subagentModel = inheritOrSubagentModel(selection.subagentModel, prev.subagentModel);

  const steps = { ...cfg.steps };
  if (!model && !effort && !subagentModel && fanOut === undefined && askQuestions === undefined) delete steps[step];
  else steps[step] = {
    ...(model && { model }),
    ...(effort && { effort }),
    ...(engine && { engine }),
    ...(subagentModel && { subagentModel }),
    ...(fanOut !== undefined && { fanOut }),
    ...(askQuestions !== undefined && { askQuestions }),
  };

  const updated = { ...cfg, steps };
  writeLegacy(key, updated);
  return updated;
}

export async function addCustomModel(projectDir, input = {}) {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!id) throw new Error('model id is required');
  if (PREDEFINED_MODELS.some((m) => m.id.toLowerCase() === id.toLowerCase())) {
    throw new Error(`"${id}" is already a predefined model`);
  }
  if (listGlobalModels().some((m) => m.id.toLowerCase() === id.toLowerCase())) {
    throw new Error(`"${id}" is already a global model`);
  }
  const key = projectKey(projectDir);
  const cfg = readRaw(projectDir);
  if (cfg.customModels.some((m) => m.id.toLowerCase() === id.toLowerCase())) {
    throw new Error(`a model with id "${id}" already exists`);
  }
  const label = (typeof input.label === 'string' && input.label.trim()) || id;
  const updated = { ...cfg, customModels: [...cfg.customModels, { id, label }] };
  writeLegacy(key, updated);
  return updated;
}

export async function removeCustomModel(projectDir, id) {
  const target = (typeof id === 'string' ? id : '').trim();
  const lc = target.toLowerCase();
  const key = projectKey(projectDir);
  const cfg = readRaw(projectDir);

  const customModels = cfg.customModels.filter((m) => m.id.toLowerCase() !== lc);
  const steps = {};
  for (const [k, v] of Object.entries(cfg.steps)) {
    if (v?.model && v.model.toLowerCase() === lc) continue;
    steps[k] = v;
  }
  const updated = { ...cfg, customModels, steps };

  tx(() => {
    prepare(`
      INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra)
      VALUES (?, ?, ?, NULL, '{}')
      ON CONFLICT(project_key) DO UPDATE SET steps = excluded.steps, custom_models = excluded.custom_models
    `).run(key, JSON.stringify(steps), JSON.stringify(customModels));
    prepare(
      'DELETE FROM config_workflow_nodes WHERE project_key = ? AND model = ? COLLATE NOCASE'
    ).run(key, target);
  });
  return updated;
}

export async function promoteCustomModel(projectDir, id) {
  const target = (typeof id === 'string' ? id : '').trim();
  const lc = target.toLowerCase();
  const cfg = readRaw(projectDir);
  const entry = cfg.customModels.find((m) => m.id.toLowerCase() === lc);
  if (!entry) throw new Error(`unknown project model "${target}"`);
  if (!listGlobalModels().some((m) => m.id.toLowerCase() === lc)) {
    await addGlobalModel({ id: entry.id, label: entry.label });
  }
  const updated = { ...cfg, customModels: cfg.customModels.filter((m) => m !== entry) };
  writeLegacy(projectKey(projectDir), updated);
  return updated;
}

function cleanNodeSel(selection) {
  const model = typeof selection?.model === 'string' ? selection.model.trim() : '';
  const effort = typeof selection?.effort === 'string' ? selection.effort.trim() : '';
  const subagentModel = isSubagentModelValue(selection?.subagentModel) ? selection.subagentModel : '';
  const fanOut = typeof selection?.fanOut === 'boolean' ? selection.fanOut : undefined;
  const askQuestions = typeof selection?.askQuestions === 'boolean' ? selection.askQuestions : undefined;
  if (!model && !effort && !subagentModel && fanOut === undefined && askQuestions === undefined) return null;
  const engine = pickEngine({ model, engine: selection?.engine });
  return {
    ...(model && { model }),
    ...(effort && { effort }),
    ...(engine && { engine }),
    ...(subagentModel && { subagentModel }),
    ...(fanOut !== undefined && { fanOut }),
    ...(askQuestions !== undefined && { askQuestions }),
  };
}

function storedRolePicks(text) {
  if (typeof text !== 'string' || !text) return null;
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const pick = ROLE_KEY_RE.test(k) ? cleanPick(v) : null;
    if (pick) out[k] = pick;
  }
  return Object.keys(out).length ? out : null;
}

function assertCatalogPick(model, effort, models, engine = null, { stored = false, kept = null } = {}) {
  const entry = model ? models.find((m) => m.id === model) : null;
  if (model && !entry) {
    if (kept?.model === model && (engine === null || stored) && (!effort || effort === kept.effort)) return;
    throw new Error(`unknown model "${model}"`);
  }
  if (engine !== null) {
    if (typeof engine !== 'string') throw new Error('engine must be a string');
    if (!MODEL_ENGINE_NAMES.includes(engine)) throw new Error(`unknown harness "${engine.slice(0, 32)}"`);
    if (!model) throw new Error('select a model before choosing a harness');
    if (!stored && !runsOn(entry, engine)) throw new Error(`model "${model}" does not run on ${engineLabel(engine)}`);
  }
  if (effort) {
    if (!ALL_EFFORTS.includes(effort)) throw new Error(`unknown effort "${effort}"`);
    if (!entry) throw new Error('select a model before choosing an effort');
    if (!(engine ? pickEffortsOn(entry, engine) : entry.efforts).includes(effort)) {
      throw new Error(`model "${model}" does not support effort "${effort}"`);
    }
  }
}

function writtenEngine(raw, { model, effort, prevModel, prevEngine, prevEffort, models }) {
  const sameModel = !!model && model === prevModel;
  const prev = typeof prevEngine === 'string' && MODEL_ENGINE_NAMES.includes(prevEngine) ? prevEngine : null;
  const kept = { model: prevModel, effort: prevEffort };
  if (raw === undefined) {
    if (!sameModel || !prev) return null;
    assertCatalogPick(model, effort, models, prev, { stored: true, kept });
    return prev;
  }
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new Error('engine must be a string');
  assertCatalogPick(model, effort, models, raw, { stored: sameModel && raw === prev, kept });
  return raw;
}

const MAX_ROLE_PICKS = 12;

function cleanRolePicks(raw, models) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('roles must be an object keyed by role');
  const keys = Object.keys(raw);
  if (keys.length > MAX_ROLE_PICKS) throw new Error(`roles names more than ${MAX_ROLE_PICKS} roles`);
  const out = {};
  for (const k of keys) {
    if (!ROLE_KEY_RE.test(k)) throw new Error(`role key ${JSON.stringify(k.slice(0, 64))} must be 1–24 lowercase letters`);
    const rawEngine = raw[k] && typeof raw[k] === 'object' ? raw[k].engine : undefined;
    const engine = rawEngine === undefined || rawEngine === null || rawEngine === '' ? null : rawEngine;
    if (engine !== null && typeof engine !== 'string') throw new Error('engine must be a string');
    const pick = cleanPick(raw[k]);
    if (!pick) { if (engine !== null) assertCatalogPick('', '', models, engine); continue; }
    assertCatalogPick(pick.model || '', pick.effort || '', models, engine);
    out[k] = pick;
  }
  return out;
}

function readWorkflowsMap(key) {
  getDb();
  // Why: On a plain {} a stored id of __proto__ makes every later read of this project throw.
  const workflows = Object.create(null);
  const ensure = (wf) => {
    if (!workflows[wf]) workflows[wf] = { nodes: {}, feedbacks: {}, wires: {} };
    return workflows[wf];
  };
  for (const r of prepare(
    'SELECT workflow_id, node_id, model, effort, engine, fan_out, ask_questions, subagent_model, roles FROM config_workflow_nodes WHERE project_key = ?'
  ).all(key)) {
    const sel = {};
    if (r.model) sel.model = r.model;
    if (r.effort) sel.effort = r.effort;
    const engine = pickEngine({ model: r.model, engine: r.engine });
    if (engine) sel.engine = engine;
    if (isSubagentModelValue(r.subagent_model)) sel.subagentModel = r.subagent_model;
    if (r.fan_out !== null && r.fan_out !== undefined) sel.fanOut = !!r.fan_out;
    if (r.ask_questions !== null && r.ask_questions !== undefined) sel.askQuestions = !!r.ask_questions;
    const roles = storedRolePicks(r.roles);
    if (roles) sel.roles = roles;
    if (Object.keys(sel).length) ensure(r.workflow_id).nodes[r.node_id] = sel;
  }
  for (const r of prepare(
    'SELECT workflow_id, fb_id, max_cycles FROM config_workflow_feedbacks WHERE project_key = ?'
  ).all(key)) {
    ensure(r.workflow_id).feedbacks[r.fb_id] = { maxCycles: r.max_cycles };
  }
  for (const r of prepare(
    'SELECT workflow_id, wire_id, max_cycles FROM config_workflow_wires WHERE project_key = ?'
  ).all(key)) {
    ensure(r.workflow_id).wires[r.wire_id] = { maxCycles: r.max_cycles };
  }
  return { ...workflows };
}

export async function readRunConfig(projectDir) {
  const key = projectKey(projectDir);
  const row = readConfigRow(key);
  const legacy = row
    ? { steps: sanitizeSteps(parseJson(row.steps, {})), customModels: sanitizeCustom(parseJson(row.custom_models, [])) }
    : defaultConfig();
  const out = { ...legacy, workflows: readWorkflowsMap(key) };
  const extra = row ? parseJson(row.extra, {}) : {};
  if (extra.webUiTesting && typeof extra.webUiTesting === 'object') out.webUiTesting = extra.webUiTesting;
  for (const [k, v] of Object.entries(extra)) {
    if (k !== 'webUiTesting' && k !== PR_REMOTES_KEY && k !== TEAM_METRICS_KEY && k !== TEAM_POLICY_KEY && k !== NIGHT_MODE_KEY && k !== SYNC_PREFS_KEY && k !== PROJECT_SETTINGS_KEY && k !== 'humanInLoopSet' && k !== ACTIONS_KEY && k !== ACTIONS_META_KEY && !(k in out)) out[k] = v;
  }
  const active = row && typeof row.active_workflow_id === 'string' ? row.active_workflow_id.trim() : '';
  const teamWf = active ? undefined : teamDefault(projectDir, 'workflows.default');
  out.activeWorkflowId = active || (typeof teamWf === 'string' && teamWf ? teamWf : AUTO_WORKFLOW_ID);
  if (!active && teamWf) out.activeWorkflowSource = 'team-policy';
  if (row && row.human_in_loop === 0) out.humanInLoop = false;
  else if (!extra.humanInLoopSet && teamDefault(projectDir, 'run.humanInLoop') === false) out.humanInLoop = false;
  delete out.humanInLoopSet;
  return out;
}

export async function setNodeModel(projectDir, workflowId, nodeId, selection = {}) {
  const model = typeof selection.model === 'string' ? selection.model.trim() : '';
  const effort = typeof selection.effort === 'string' ? selection.effort.trim() : '';
  const models = await listModels(projectDir);
  const key = projectKey(projectDir);
  getDb();
  const prev = prepare(
    'SELECT model, effort, engine, fan_out, ask_questions, subagent_model, roles FROM config_workflow_nodes WHERE project_key = ? AND workflow_id = ? AND node_id = ?'
  ).get(key, workflowId, nodeId);
  const engine = writtenEngine(selection.engine, { model, effort, prevModel: prev?.model, prevEngine: prev?.engine, prevEffort: prev?.effort, models });
  if (!engine) assertCatalogPick(model, effort, models, null, { kept: { model: prev?.model, effort: prev?.effort } });
  const roles = selection.roles === undefined ? undefined : cleanRolePicks(selection.roles, models);

  {
    const issue = subagentModelIssue(selection.subagentModel);
    if (issue) throw new Error(issue);
  }

  const prevFanOut = prev && prev.fan_out !== null && prev.fan_out !== undefined ? !!prev.fan_out : undefined;
  const fanOut = inheritOr(selection.fanOut, prevFanOut);
  const prevAsk = prev && prev.ask_questions !== null && prev.ask_questions !== undefined ? !!prev.ask_questions : undefined;
  const askQuestions = inheritOr(selection.askQuestions, prevAsk);
  const subagentModel = inheritOrSubagentModel(selection.subagentModel, prev && prev.subagent_model);
  const sel = cleanNodeSel({ model: selection.model, effort: selection.effort, engine, subagentModel, fanOut, askQuestions });
  const rolesJson = roles === undefined ? (prev?.roles ?? null) : (Object.keys(roles).length ? JSON.stringify(roles) : null);

  tx(() => {
    if (!sel && !rolesJson) {
      prepare(
        'DELETE FROM config_workflow_nodes WHERE project_key = ? AND workflow_id = ? AND node_id = ?'
      ).run(key, workflowId, nodeId);
      return;
    }
    prepare(`
      INSERT INTO config_workflow_nodes (project_key, workflow_id, node_id, model, effort, engine, fan_out, ask_questions, subagent_model, roles)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_key, workflow_id, node_id)
      DO UPDATE SET model = excluded.model, effort = excluded.effort, engine = excluded.engine,
                    fan_out = excluded.fan_out, ask_questions = excluded.ask_questions,
                    subagent_model = excluded.subagent_model, roles = excluded.roles
    `).run(
      key, workflowId, nodeId,
      sel?.model ?? null,
      sel?.effort ?? null,
      sel?.engine ?? null,
      sel?.fanOut === undefined ? null : (sel.fanOut ? 1 : 0),
      sel?.askQuestions === undefined ? null : (sel.askQuestions ? 1 : 0),
      sel?.subagentModel ?? null,
      rolesJson,
    );
  });
}

export async function setFeedbackCycles(projectDir, workflowId, fbId, maxCycles) {
  const n = Math.max(1, Math.floor(Number(maxCycles) || 0) || 1);
  const key = projectKey(projectDir);
  tx(() => {
    prepare(`
      INSERT INTO config_workflow_feedbacks (project_key, workflow_id, fb_id, max_cycles)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(project_key, workflow_id, fb_id) DO UPDATE SET max_cycles = excluded.max_cycles
    `).run(key, workflowId, fbId, n);
  });
}

export async function setWireCycles(projectDir, workflowId, wireId, maxCycles) {
  const n = Math.max(1, Math.floor(Number(maxCycles) || 0) || 1);
  const key = projectKey(projectDir);
  tx(() => {
    prepare(`
      INSERT INTO config_workflow_wires (project_key, workflow_id, wire_id, max_cycles)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(project_key, workflow_id, wire_id) DO UPDATE SET max_cycles = excluded.max_cycles
    `).run(key, workflowId, wireId, n);
  });
}

export async function resetWorkflowConfig(projectDir, workflowId) {
  const id = String(workflowId || '').trim();
  if (!id) throw new Error('workflowId is required');
  const key = projectKey(projectDir);
  const clearLegacy = capabilitiesOf(id).takesRoleSteps;
  const cfg = clearLegacy ? readRaw(projectDir) : null;
  getDb();
  tx(() => {
    prepare('DELETE FROM config_workflow_nodes WHERE project_key = ? AND workflow_id = ?').run(key, id);
    prepare('DELETE FROM config_workflow_feedbacks WHERE project_key = ? AND workflow_id = ?').run(key, id);
    prepare('DELETE FROM config_workflow_wires WHERE project_key = ? AND workflow_id = ?').run(key, id);
    if (clearLegacy) {
      prepare(`
        INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra)
        VALUES (?, '{}', ?, NULL, '{}')
        ON CONFLICT(project_key) DO UPDATE SET steps = '{}'
      `).run(key, JSON.stringify(cfg.customModels || []));
    }
  });
}

export async function setActiveWorkflow(projectDir, workflowId) {
  const key = projectKey(projectDir);
  const active = String(workflowId || '').trim();
  tx(() => {
    prepare(`
      INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra)
      VALUES (?, '{}', '[]', ?, '{}')
      ON CONFLICT(project_key) DO UPDATE SET active_workflow_id = excluded.active_workflow_id
    `).run(key, active);
  });
}

// Why: Another process may write another key: read extra inside the transaction, or that key's change is lost.

function readExtraKey(key, name) {
  const row = prepare('SELECT extra FROM project_config WHERE project_key = ?').get(key);
  return (row ? parseJson(row.extra, {}) : {})[name];
}

// Why: Read and write share one transaction: another process may save another
// key of `extra` in between, and its value would be lost.
function mutateExtraKey(key, name, mutate) {
  let next;
  tx(() => {
    const row = prepare('SELECT extra FROM project_config WHERE project_key = ?').get(key);
    const extra = row ? parseJson(row.extra, {}) : {};
    next = mutate(extra[name]);
    if (next === undefined) delete extra[name]; else extra[name] = next;
    prepare(`
      INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra)
      VALUES (?, '{}', '[]', NULL, ?)
      ON CONFLICT(project_key) DO UPDATE SET extra = excluded.extra
    `).run(key, JSON.stringify(extra));
  });
  return next;
}
const writeExtraKey = (key, name, value) => mutateExtraKey(key, name, () => value);
const fieldsOf = (v) => (typeof v === 'object' ? v : {});
const mergeExtraKey = (key, name, patch) => mutateExtraKey(key, name, (cur) => ({ ...fieldsOf(cur), ...patch }));

const PR_REMOTES_KEY = 'prRemotes';

function sanitizeRemoteName(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= 200 ? s : null;
}

export function readPrRemotePrefs(projectDir) {
  const row = readConfigRow(projectKey(projectDir));
  const extra = row ? parseJson(row.extra, {}) : {};
  const p = extra[PR_REMOTES_KEY];
  if (!p || typeof p !== 'object') return null;
  const pushRemote = sanitizeRemoteName(p.pushRemote);
  const baseRemote = sanitizeRemoteName(p.baseRemote);
  return pushRemote || baseRemote ? { pushRemote, baseRemote } : null;
}

export async function setPrRemotePrefs(projectDir, { pushRemote, baseRemote } = {}) {
  writeExtraKey(projectKey(projectDir), PR_REMOTES_KEY,
    { pushRemote: sanitizeRemoteName(pushRemote), baseRemote: sanitizeRemoteName(baseRemote) });
}

export const TEAM_METRICS_KEY = 'teamMetrics';

function assertProjectKey(key) {
  if (typeof key !== 'string' || !PROJECT_KEY_RE.test(key)) {
    throw new TypeError(`project prefs take a projectKey(), not ${JSON.stringify(key)}. Did you pass a directory?`);
  }
  return key;
}

export function readTeamMetricsPrefs(key) {
  const v = readExtraKey(assertProjectKey(key), TEAM_METRICS_KEY);
  return isObj(v) ? v : null;
}

export function writeTeamMetricsPrefs(key, patch) {
  return mergeExtraKey(assertProjectKey(key), TEAM_METRICS_KEY, patch);
}

const TEAM_REPO_KEY = 'teamRepo';

export function readTeamRepo(key) {
  const v = readExtraKey(assertProjectKey(key), TEAM_REPO_KEY);
  return typeof v === 'string' && v ? v : null;
}

export function writeTeamRepo(key, repo) {
  writeExtraKey(assertProjectKey(key), TEAM_REPO_KEY, repo == null ? undefined : String(repo));
}

const ACTIONS_KEY = 'actions';
const ACTIONS_META_KEY = 'actionsMeta';

export function readProjectActions(key) {
  const stored = readExtraKey(assertProjectKey(key), ACTIONS_KEY);
  try { return normalizeProjectActions(stored || {}); } catch { return { ...EMPTY_PROJECT_ACTIONS, actions: [] }; }
}

export function writeProjectActions(key, raw) {
  assertProjectKey(key);
  const next = normalizeProjectActions(raw);
  writeExtraKey(key, ACTIONS_KEY, next);
  return next;
}

export function readActionsMeta(key) {
  const v = readExtraKey(assertProjectKey(key), ACTIONS_META_KEY);
  return v && typeof v === 'object' ? v : {};
}

export function writeActionsMeta(key, patch) {
  mergeExtraKey(assertProjectKey(key), ACTIONS_META_KEY, patch);
}

const EXEC_ENV_KEY = 'execEnvProject';
const emptyExecEnv = () => ({ config: {}, spec: null, builds: {} });
function execEnvOf(v) {
  if (!isObj(v)) return emptyExecEnv();
  const obj = (x) => (isObj(x) ? x : {});
  return { config: obj(v.config), spec: v.spec && typeof v.spec === 'object' ? v.spec : null, builds: obj(v.builds) };
}
export function readProjectExecEnv(key) {
  return execEnvOf(readExtraKey(assertProjectKey(key), EXEC_ENV_KEY));
}
export function updateProjectExecEnv(key, mutate) {
  return mutateExtraKey(assertProjectKey(key), EXEC_ENV_KEY, (cur) => { const next = execEnvOf(cur); mutate(next); return next; });
}

export const TEAM_POLICY_KEY = 'teamPolicy';

export function readTeamPolicyPrefs(key) {
  const v = readExtraKey(assertProjectKey(key), TEAM_POLICY_KEY);
  return isObj(v) ? v : null;
}

export function writeTeamPolicyPrefs(key, patch) {
  return mergeExtraKey(assertProjectKey(key), TEAM_POLICY_KEY, patch);
}

export const PROJECT_SETTINGS_KEY = 'settings';
export const NIGHT_MODE_KEY = 'nightMode';

export function readNightModePrefs(key) {
  const v = readExtraKey(assertProjectKey(key), NIGHT_MODE_KEY);
  return isObj(v) && Object.keys(v).length ? v : null;
}

export function writeNightModePrefs(key, patch) {
  assertProjectKey(key);
  const { __unset = [], ...rest } = patch || {};
  const clean = patch === null ? null : validateNightPatch(rest, { level: 'project' });
  return mutateExtraKey(key, NIGHT_MODE_KEY, (cur) => {
    if (clean === null) return undefined;
    const next = { ...cur, ...clean };
    for (const k of Array.isArray(__unset) ? __unset : []) delete next[k];
    return Object.keys(next).length ? next : undefined;
  }) ?? null;
}

export const SYNC_PREFS_KEY = 'sync';

export function readSyncPrefs(key) {
  const v = readExtraKey(assertProjectKey(key), SYNC_PREFS_KEY);
  return isObj(v) ? v : null;
}

export function writeSyncPrefs(key, patch) {
  return mutateExtraKey(assertProjectKey(key), SYNC_PREFS_KEY, (cur) => {
    const next = { ...fieldsOf(cur) };
    for (const [k, v] of Object.entries(patch || {})) { if (v === null) delete next[k]; else next[k] = v; }
    return Object.keys(next).length ? next : undefined;
  }) ?? null;
}

export const RUN_TAGS_KEY = 'runTags';

export function readProjectDefaultTags(key) {
  const list = readExtraKey(assertProjectKey(key), RUN_TAGS_KEY)?.defaults;
  return Array.isArray(list) ? normaliseTags(list).tags : [];
}

export function writeProjectDefaultTags(key, tags) {
  writeExtraKey(assertProjectKey(key), RUN_TAGS_KEY, tags.length ? { defaults: tags } : undefined);
  return tags;
}

export async function setHumanInLoop(projectDir, value) {
  const key = projectKey(projectDir);
  const v = value === false ? 0 : 1;
  tx(() => {
    prepare(`
      INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra, human_in_loop)
      VALUES (?, '{}', '[]', NULL, '{}', ?)
      ON CONFLICT(project_key) DO UPDATE SET human_in_loop = excluded.human_in_loop
    `).run(key, v);
    const row = prepare('SELECT extra FROM project_config WHERE project_key = ?').get(key);
    const extra = row ? parseJson(row.extra, {}) : {};
    if (!extra.humanInLoopSet) {
      extra.humanInLoopSet = true;
      prepare('UPDATE project_config SET extra = ? WHERE project_key = ?').run(JSON.stringify(extra), key);
    }
  });
}

export async function resolveRunConfig(projectDir, workflowId) {
  if (!projectDir) return { nodes: {}, wires: {}, feedbacks: {} };
  const wf = readWorkflowsMap(projectKey(projectDir))[workflowId] || {};
  return {
    nodes: wf.nodes && typeof wf.nodes === 'object' ? wf.nodes : {},
    wires: wf.wires && typeof wf.wires === 'object' ? wf.wires : {},
    feedbacks: wf.feedbacks && typeof wf.feedbacks === 'object' ? wf.feedbacks : {},
  };
}

export function allProjectConfigRows() {
  getDb();
  return prepare('SELECT project_key, steps, custom_models FROM project_config').all().map((r) => ({
    projectKey: r.project_key,
    steps: sanitizeSteps(parseJson(r.steps, {})),
    customModels: sanitizeCustom(parseJson(r.custom_models, [])),
  }));
}

export function globalModelRefs(id) {
  const lc = (typeof id === 'string' ? id : '').trim().toLowerCase();
  if ([PREDEFINED_MODELS, codexBuiltinModels(), COPILOT_BUILTIN_MODELS].some((list) => list.some((m) => m.id.toLowerCase() === lc))) {
    return { predefinedShadow: true, steps: [], nodes: [] };
  }
  const defrag = memoryDefragModel().model;
  return {
    predefinedShadow: false,
    ...refsForModelId(lc, allProjectConfigRows()),
    ...(defrag && defrag.toLowerCase() === lc ? { memoryDefrag: true } : {}),
  };
}

export function projectModelPicks() {
  const rows = allProjectConfigRows();
  const legacy = new Map(rows.map((r) => [r.projectKey, new Set(r.customModels.map((m) => m.id.toLowerCase()))]));
  const legacyKeeps = (key, model) => !!legacy.get(key)?.has(model.toLowerCase());
  const picks = [];
  for (const r of rows) {
    for (const [step, v] of Object.entries(r.steps)) {
      if (typeof v?.model === 'string' && v.model && !legacyKeeps(r.projectKey, v.model)) {
        picks.push({ kind: 'project-step', projectKey: r.projectKey, step, model: v.model });
      }
    }
  }
  for (const n of prepare('SELECT project_key, workflow_id, node_id, model FROM config_workflow_nodes WHERE model IS NOT NULL').all()) {
    if (typeof n.model === 'string' && n.model && !legacyKeeps(n.project_key, n.model)) {
      picks.push({ kind: 'project-node', projectKey: n.project_key, workflowId: n.workflow_id, nodeId: n.node_id, model: n.model });
    }
  }
  return picks;
}

function refsForModelId(lc, rows) {
  const keep = new Set(rows
    .filter((r) => r.customModels.some((m) => m.id.toLowerCase() === lc))
    .map((r) => r.projectKey));
  const steps = [];
  for (const r of rows) {
    if (keep.has(r.projectKey)) continue;
    for (const [step, v] of Object.entries(r.steps)) {
      if (v?.model && v.model.toLowerCase() === lc) steps.push({ projectKey: r.projectKey, step });
    }
  }
  const nodes = prepare(
    'SELECT project_key, workflow_id, node_id FROM config_workflow_nodes WHERE model = ? COLLATE NOCASE'
  ).all(lc)
    .filter((r) => !keep.has(r.project_key))
    .map((r) => ({ projectKey: r.project_key, workflowId: r.workflow_id, nodeId: r.node_id }));
  return { steps, nodes };
}

export function referencedPluginModels(pluginName) {
  const all = allPluginModels();
  const mine = all.filter((m) => m.plugin === pluginName);
  if (!mine.length) return [];
  const globalIds = new Set(listGlobalModels().map((m) => m.id.toLowerCase()));
  const predefinedIds = new Set(PREDEFINED_MODELS.map((m) => m.id.toLowerCase()));
  const rows = allProjectConfigRows();
  const out = [];
  for (const m of mine) {
    const lc = m.id.toLowerCase();
    if (globalIds.has(lc) || predefinedIds.has(lc)) continue;
    if (all.some((o) => o.plugin !== pluginName && o.id.toLowerCase() === lc)) continue;
    const { steps, nodes } = refsForModelId(lc, rows);
    if (steps.length || nodes.length) out.push({ id: m.id, steps, nodes });
  }
  return out;
}

export async function removeGlobalModelAndRefs(id) {
  const target = (typeof id === 'string' ? id : '').trim();
  settingsToChange();
  // Why: Stop before the purge: a plugin may ship this id, and the purge would clear its picks in every project.
  if (!listGlobalModels().some((m) => m.id.toLowerCase() === target.toLowerCase())) {
    throw new Error(`unknown model id ${JSON.stringify(target)}`);
  }
  const refs = globalModelRefs(id);
  let clearedSteps = 0;
  let clearedNodes = 0;
  if (!refs.predefinedShadow && (refs.steps.length || refs.nodes.length)) {
    const lc = String(id).trim().toLowerCase();
    const rows = allProjectConfigRows();
    const stepKeysByProject = new Map(refs.steps.map((s) => [s.projectKey, true]));
    tx(() => {
      for (const r of rows) {
        if (!stepKeysByProject.has(r.projectKey)) continue;
        const filtered = {};
        for (const [k, v] of Object.entries(r.steps)) {
          if (v?.model && v.model.toLowerCase() === lc) {
            clearedSteps += 1;
            const { model: _m, effort: _e, ...rest } = v;
            if (Object.keys(rest).length) filtered[k] = rest;
            continue;
          }
          filtered[k] = v;
        }
        prepare('UPDATE project_config SET steps = ? WHERE project_key = ?')
          .run(JSON.stringify(filtered), r.projectKey);
      }
      for (const n of refs.nodes) {
        clearedNodes += prepare(`
          UPDATE config_workflow_nodes SET model = NULL, effort = NULL
          WHERE project_key = ? AND workflow_id = ? AND node_id = ?
        `).run(n.projectKey, n.workflowId, n.nodeId).changes;
        prepare(`
          DELETE FROM config_workflow_nodes
          WHERE project_key = ? AND workflow_id = ? AND node_id = ?
            AND fan_out IS NULL AND ask_questions IS NULL AND subagent_model IS NULL
        `).run(n.projectKey, n.workflowId, n.nodeId);
      }
    });
  }
  if (refs.memoryDefrag) await setMemoryDefragModel(null);
  await removeGlobalModel(id);
  return { clearedSteps, clearedNodes, predefinedShadow: refs.predefinedShadow, ...(refs.memoryDefrag ? { clearedMemoryDefrag: true } : {}) };
}
