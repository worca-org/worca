import { ENGINES, ENGINE_NAMES, HELPER_ENGINES, MODEL_ENGINE_NAMES, SIGN_IN_ENGINE_NAMES, CHAT_ENGINE_NAMES } from '../shared/engine-switch.mjs';
import { HARNESS_EFFORTS, HARNESS_DEFAULT_EFFORTS } from '../shared/connections.mjs';

export { HELPER_ENGINES };

export const EFFORTS = HARNESS_EFFORTS.claude;
export const CODEX_EFFORTS = HARNESS_EFFORTS.codex;
export const CODEX_DEFAULT_EFFORTS = HARNESS_DEFAULT_EFFORTS.codex;
export const CURSOR_EFFORTS = HARNESS_EFFORTS.cursor;
export const GOOSE_EFFORTS = HARNESS_EFFORTS.goose;
export const OPENCODE_EFFORTS = HARNESS_EFFORTS.opencode;
export const QWEN_EFFORTS = HARNESS_EFFORTS.qwen;
export const GEMINI_EFFORTS = HARNESS_EFFORTS.gemini;
export const COPILOT_EFFORTS = HARNESS_EFFORTS.copilot;
export const COPILOT_MODEL_PREFIX = 'copilot/';
export function copilotWireModel(id) {
  const s = typeof id === 'string' ? id.trim() : '';
  return s.toLowerCase().startsWith(COPILOT_MODEL_PREFIX) ? s.slice(COPILOT_MODEL_PREFIX.length) : s;
}
export const MODEL_ENGINES = [...MODEL_ENGINE_NAMES];
export const RUN_ENGINES = [...ENGINE_NAMES];
export function helperEngineFor(engine) { return RUN_ENGINES.includes(engine) && ENGINES[engine].helpers ? engine : 'claude'; }
export const OWN_SIGNIN_ENGINES = [...SIGN_IN_ENGINE_NAMES];
const OWN_SIGNIN_NOTE = Object.freeze({ cursor: 'cursor-agent connects with its own sign-in', gemini: 'Antigravity (agy) connects with its own Google sign-in',
  goose: 'Goose connects through its own providers', opencode: 'OpenCode connects through its own providers', qwen: 'qwen connects with its own sign-in' });
export const OPENCODE_ZEN_RE = /^opencode\//i;
export const AGY_FIXED_EFFORT_RE = /(?:-(?:none|minimal|low|medium|high|xhigh|max)$|^gemini-pro-orchestrator(?:$|-))/i;
export function aModelOf(engine) { return `${/^[aeiou]/i.test(String(engine)) ? 'an' : 'a'} ${engine} model`; }
export function ownSignInNote(engine) { return OWN_SIGNIN_NOTE[engine] || ''; }
const PROVIDER_MODEL_ID_RE = /^[^/\s]+\/\S+$/;
const MODEL_ID_HINT = Object.freeze({ goose: 'a goose model id is provider/model (for example google/gemini-2.5-flash)',
  opencode: 'an opencode model id is provider/model (as `opencode models` lists it)' });
export function modelIdProblem(engine, id) {
  return MODEL_ID_HINT[engine] && !PROVIDER_MODEL_ID_RE.test(String(id ?? '')) ? MODEL_ID_HINT[engine] : null;
}
export const ASK_ENGINES = [...CHAT_ENGINE_NAMES];
export const lockedChatEngine = (engine) => engine !== 'claude' && ASK_ENGINES.includes(engine);
export function effortsForEngine(engine) {
  return Object.hasOwn(HARNESS_EFFORTS, engine) ? HARNESS_EFFORTS[engine] : EFFORTS;
}
export function defaultEffortsFor(engine) {
  return Object.hasOwn(HARNESS_DEFAULT_EFFORTS, engine) ? HARNESS_DEFAULT_EFFORTS[engine] : EFFORTS;
}
export const ALL_EFFORTS = [...new Set([...EFFORTS, ...CODEX_EFFORTS, ...COPILOT_EFFORTS])];

export const AUX_EFFORT = 'low';

export const TIER_MODEL_ENV_KEYS = Object.freeze([
  'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
]);

export function withTierModelEnv(env, modelId) {
  if (!env || typeof env !== 'object' || !('ANTHROPIC_BASE_URL' in env)) return env;
  const wire = (typeof env.ANTHROPIC_MODEL === 'string' && env.ANTHROPIC_MODEL.trim())
    || (typeof modelId === 'string' ? modelId.trim() : '');
  if (!wire) return env;
  const out = { ...env };
  for (const k of TIER_MODEL_ENV_KEYS) if (!(k in out)) out[k] = wire;
  return out;
}

export const PROVIDER_MODE_ENV_KEYS = Object.freeze([
  'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_FOUNDRY',
]);

export function withPinnedTierModels(env, pins, settingsEnv = {}) {
  if (!env || typeof env !== 'object' || !pins) return env;
  const on = (v) => typeof v === 'string' && v !== '' && v !== '0' && v.toLowerCase() !== 'false';
  if (PROVIDER_MODE_ENV_KEYS.some((k) => on(env[k]) || on(settingsEnv?.[k]))) return env;
  const keys = { opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL', sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL', haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL' };
  let out = env;
  for (const [tier, key] of Object.entries(keys)) {
    const id = typeof pins[tier] === 'string' ? pins[tier].trim() : '';
    if (!id || key in env) continue;
    if (tier === 'haiku' && 'ANTHROPIC_SMALL_FAST_MODEL' in env) continue;
    if (out === env) out = { ...env };
    out[key] = id;
  }
  return out;
}

export function withProviderModesOff(env) {
  if (!env || typeof env !== 'object' || !('ANTHROPIC_BASE_URL' in env)) return env;
  const out = { ...env };
  for (const k of PROVIDER_MODE_ENV_KEYS) if (!(k in out)) out[k] = '0';
  return out;
}

export const STREAM_TIMEOUT_MS = '1800000';
export const STREAM_TIMEOUT_ENV = Object.freeze({
  API_FORCE_IDLE_TIMEOUT: '0',
  API_TIMEOUT_MS: STREAM_TIMEOUT_MS,
  CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: STREAM_TIMEOUT_MS,
  CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS: STREAM_TIMEOUT_MS,
  CLAUDE_STREAM_IDLE_TIMEOUT_MS: STREAM_TIMEOUT_MS,
});
export const STREAM_TIMEOUT_ENV_KEYS = Object.freeze(Object.keys(STREAM_TIMEOUT_ENV));

const cliTruthy = (v) => typeof v === 'string' && ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());

export function withStreamTimeouts(env) {
  if (!env || typeof env !== 'object') return env;
  const routed = PROVIDER_MODE_ENV_KEYS.some((k) => cliTruthy(env[k])) || !!env.ANTHROPIC_BASE_URL;
  if (!routed) return env;
  const out = { ...env };
  for (const [k, v] of Object.entries(STREAM_TIMEOUT_ENV)) if (!(k in out)) out[k] = v;
  return out;
}

export const RESERVED_MODEL_ENV_KEYS = [
  'PATH', 'HOME', 'TMPDIR', 'SHELL', 'USER', 'LOGNAME', 'TERM',
  'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS',
  'CLAUDECODE', 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_FORK_SUBAGENT',
  'CLAUDE_CODE_SIMPLE', 'CLAUDE_CODE_SAFE_MODE',
];
export const RESERVED_MODEL_ENV_PREFIXES = ['WORCA_'];

export function isReservedModelEnvKey(key) {
  return RESERVED_MODEL_ENV_KEYS.includes(key)
    || RESERVED_MODEL_ENV_PREFIXES.some((p) => typeof key === 'string' && key.startsWith(p));
}

export function isMcpRegistryEnvKey(key) {
  return typeof key === 'string' && /^MCP(SECRET|CHILD)_/i.test(key);
}
const ENV_REF_RE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

export function modelEnvRef(value) {
  const m = typeof value === 'string' ? value.match(ENV_REF_RE) : null;
  return m ? m[1] : null;
}

const VAULT_REF_RE = /^worca:vault:v1:[A-Za-z0-9_-]{22}$/;

export function prepareModelEnv(modelEnv, sourceEnv = process.env, { resolveRef } = {}) {
  const env = {};
  const dropped = [];
  for (const [k, v] of Object.entries(modelEnv || {})) {
    if (isReservedModelEnvKey(k) || isMcpRegistryEnvKey(k) || typeof v !== 'string') { dropped.push(k); continue; }
    if (VAULT_REF_RE.test(v)) {
      const t = resolveRef ? resolveRef(v, k) : '';
      if (t) env[k] = t; else dropped.push(k);
      continue;
    }
    const ref = modelEnvRef(v);
    if (ref !== null) {
      const resolved = sourceEnv ? sourceEnv[ref] : undefined;
      const t = typeof resolved === 'string' ? resolved.trim() : '';
      if (!t) { dropped.push(k); continue; }
      env[k] = t;
    } else {
      const t = v.trim();
      if (!t) { dropped.push(k); continue; }
      env[k] = t;
    }
  }
  return { env, dropped };
}

const OFF_WORDS = new Set(['', '0', 'false', 'no', 'off']);
const ON_WORDS = new Set(['1', 'true', 'yes', 'on']);

export function envFlagIn(env, ...names) {
  let v;
  for (const n of names) { v = env?.[n]; if (v !== undefined) break; }
  return v != null && !OFF_WORDS.has(String(v).trim().toLowerCase());
}

export function envFlag(...names) {
  return envFlagIn(process.env, ...names);
}

export function isMockEnv(env = process.env) {
  return envFlagIn(env, 'WORCA_MOCK', 'ORCH_MOCK');
}

export function envOptIn(name, env = process.env) {
  return ON_WORDS.has(String(env?.[name] ?? '').trim().toLowerCase());
}

export function maskModelEnvValue(v) {
  const s = String(v ?? '');
  return s.length > 8 ? `••••••${s.slice(-4)}` : '••••••';
}

const READABLE_MODEL_ENV_KEYS = new Set([
  'ANTHROPIC_MODEL', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_SMALL_FAST_MODEL',
]);
const READABLE_MODEL_ENV_KEY_RES = [/^ANTHROPIC_DEFAULT_[A-Z0-9]+_MODEL$/, /^CLAUDE_CODE_USE_[A-Z0-9]+$/];

export function isReadableModelEnvKey(key) {
  return typeof key === 'string'
    && (READABLE_MODEL_ENV_KEYS.has(key) || READABLE_MODEL_ENV_KEY_RES.some((re) => re.test(key)));
}

export function describeModelEnvEntry(key, value) {
  const s = String(value ?? '');
  const secret = `<set, ${s.length} chars>`;
  if (!isReadableModelEnvKey(key)) return `${key}=${secret}`;
  if (key === 'ANTHROPIC_BASE_URL') {
    let u;
    try { u = new URL(s); } catch { return `${key}=${secret}`; }
    if (u.username || u.password) { u.username = ''; u.password = ''; }
    return `${key}=${u.href}`;
  }
  return `${key}=${s}`;
}

export function describeModelEnv(env) {
  return Object.keys(env || {}).sort().map((k) => describeModelEnvEntry(k, env[k])).join(', ');
}

export const COST_RATE_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h'];

export function assertModelCost(cost) {
  if (cost === undefined || cost === null) return undefined;
  if (typeof cost !== 'object' || Array.isArray(cost)) throw new Error('cost must be an object');
  if (cost.free !== undefined && typeof cost.free !== 'boolean') throw new Error('cost.free must be a boolean');
  if (cost.free === true) return { free: true };
  if (cost.perMtok !== undefined) {
    const p = cost.perMtok;
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      throw new Error('cost.perMtok must be an object of USD-per-million-token rates');
    }
    const rates = {};
    for (const [k, v] of Object.entries(p)) {
      if (!COST_RATE_KEYS.includes(k)) {
        throw new Error(`unknown cost.perMtok rate ${JSON.stringify(k)}; allowed: ${COST_RATE_KEYS.join(', ')}`);
      }
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new Error(`cost.perMtok.${k} must be a finite number >= 0`);
      rates[k] = n;
    }
    if (!Object.keys(rates).length) throw new Error('cost.perMtok must define at least one rate');
    return { perMtok: rates };
  }
  return undefined;
}

export const SUBAGENT_MODELS = ['sonnet', 'opus', 'fable'];

export const SUBAGENT_AUTO = 'auto';

export const SUBAGENT_INHERIT = 'inherit';

export const SUBAGENT_MODEL_VALUES = [...SUBAGENT_MODELS, SUBAGENT_AUTO, SUBAGENT_INHERIT];

export const SUBAGENT_DEFAULT = SUBAGENT_AUTO;

export function isSubagentModelValue(v) {
  return typeof v === 'string' && SUBAGENT_MODEL_VALUES.includes(v);
}

export function effectiveSubagentModel(v) {
  return isSubagentModelValue(v) ? v : SUBAGENT_DEFAULT;
}

export function subagentModelIssue(v) {
  if (v == null || v === '' || isSubagentModelValue(v)) return '';
  return `unknown sub-agent model ${JSON.stringify(String(v))}`;
}

export const UPSTREAM_PROVIDERS = Object.freeze(['copilot', 'openai', 'anthropic']);
export const UPSTREAM_APIS = Object.freeze(['anthropic', 'openai-chat', 'openai-responses']);
export const PROVIDER_APIS = Object.freeze({
  copilot: Object.freeze(['anthropic', 'openai-chat', 'openai-responses']),
  openai: Object.freeze(['openai-chat', 'openai-responses']),
  anthropic: Object.freeze(['anthropic']),
});
export const TRANSLATED_APIS = Object.freeze(['openai-chat', 'openai-responses']);
export function isTranslatedApi(api) { return TRANSLATED_APIS.includes(api); }
export const BRIDGE_ROUTING_KEYS = Object.freeze([
  'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL',
]);
export const CAPABILITY_FLAGS = Object.freeze(['toolCalls', 'vision', 'reasoning']);
export const CAPABILITY_LIMITS = Object.freeze(['maxPromptTokens', 'maxOutputTokens']);
export const REASONING_EFFORT_LEVELS = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
export const CAPABILITY_LISTS = Object.freeze(['reasoningEfforts']);
const FORBIDDEN_UPSTREAM_HEADERS = new Set(['authorization', 'host', 'content-length', 'content-type', 'transfer-encoding']);
const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,80}$/;

export function assertModelCapabilities(caps) {
  if (caps === undefined || caps === null) return undefined;
  if (typeof caps !== 'object' || Array.isArray(caps)) throw new Error('upstream.capabilities must be an object');
  const out = {};
  for (const [k, v] of Object.entries(caps)) {
    if (CAPABILITY_FLAGS.includes(k)) {
      if (v === null || v === undefined) continue;
      if (typeof v !== 'boolean') throw new Error(`upstream.capabilities.${k} must be true or false`);
      out[k] = v;
    } else if (CAPABILITY_LIMITS.includes(k)) {
      if (v === null || v === undefined || v === '') continue;
      const n = Number(v);
      if (!Number.isInteger(n) || n <= 0) throw new Error(`upstream.capabilities.${k} must be a positive integer`);
      out[k] = n;
    } else if (CAPABILITY_LISTS.includes(k)) {
      if (v === null || v === undefined) continue;
      if (!Array.isArray(v)) throw new Error(`upstream.capabilities.${k} must be an array of effort levels`);
      for (const e of v) {
        if (!REASONING_EFFORT_LEVELS.includes(e)) throw new Error(`upstream.capabilities.${k}: unknown level ${JSON.stringify(e)}; allowed: ${REASONING_EFFORT_LEVELS.join(', ')}`);
      }
      const levels = REASONING_EFFORT_LEVELS.filter((e) => v.includes(e));
      if (levels.length) out[k] = levels;
    } else {
      throw new Error(`unknown upstream.capabilities key ${JSON.stringify(k)}; allowed: ${[...CAPABILITY_FLAGS, ...CAPABILITY_LIMITS, ...CAPABILITY_LISTS].join(', ')}`);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

export function isUpstreamBaseUrl(v) {
  if (typeof v !== 'string' || !v.trim()) return false;
  let u;
  try { u = new URL(v.trim()); } catch { return false; }
  return (u.protocol === 'http:' || u.protocol === 'https:') && !u.search && !u.hash;
}

export function isLocalBaseUrl(v) {
  if (!isUpstreamBaseUrl(v)) return false;
  const host = new URL(v.trim()).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || host.startsWith('fe80:')) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

export function isOpenRouterBaseUrl(v) {
  if (!isUpstreamBaseUrl(v)) return false;
  const host = new URL(v.trim()).hostname.toLowerCase();
  return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
}

export const GEMINI_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
export function isGeminiBaseUrl(v) {
  if (!isUpstreamBaseUrl(v)) return false;
  return new URL(v.trim()).hostname.toLowerCase() === 'generativelanguage.googleapis.com';
}

export const QWEN_OPENAI_BASE_URL = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1';
export const QWEN_CN_OPENAI_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
export function isQwenBaseUrl(v) {
  if (!isUpstreamBaseUrl(v)) return false;
  return /^dashscope(?:-[a-z]+)?\.aliyuncs\.com$/.test(new URL(v.trim()).hostname.toLowerCase());
}

export const OPENROUTER_SORTS = Object.freeze(['price', 'throughput', 'latency']);

function stringList(v, field) {
  if (!Array.isArray(v)) throw new Error(`${field} must be an array of strings`);
  const out = [];
  for (const s of v) {
    if (typeof s !== 'string') throw new Error(`${field} must be an array of strings`);
    if (s.trim()) out.push(s.trim());
  }
  return out;
}

export function assertOpenRouterOptions(o) {
  if (o === undefined || o === null) return undefined;
  if (typeof o !== 'object' || Array.isArray(o)) throw new Error('upstream.openrouter must be an object');
  const out = {};
  for (const k of Object.keys(o)) {
    if (k !== 'models' && k !== 'provider') throw new Error(`unknown upstream.openrouter key ${JSON.stringify(k)}; allowed: models, provider`);
  }
  if (o.models !== undefined && o.models !== null) {
    const models = stringList(o.models, 'upstream.openrouter.models');
    if (models.length) out.models = models;
  }
  const p = o.provider;
  if (p !== undefined && p !== null) {
    if (typeof p !== 'object' || Array.isArray(p)) throw new Error('upstream.openrouter.provider must be an object');
    const provider = {};
    for (const k of Object.keys(p)) {
      if (!['order', 'allow_fallbacks', 'sort'].includes(k)) throw new Error(`unknown upstream.openrouter.provider key ${JSON.stringify(k)}; allowed: order, allow_fallbacks, sort`);
    }
    if (p.order !== undefined && p.order !== null) {
      const order = stringList(p.order, 'upstream.openrouter.provider.order');
      if (order.length) provider.order = order;
    }
    if (p.allow_fallbacks !== undefined && p.allow_fallbacks !== null) {
      if (typeof p.allow_fallbacks !== 'boolean') throw new Error('upstream.openrouter.provider.allow_fallbacks must be true or false');
      provider.allow_fallbacks = p.allow_fallbacks;
    }
    if (p.sort !== undefined && p.sort !== null && p.sort !== '') {
      if (!OPENROUTER_SORTS.includes(p.sort)) throw new Error(`upstream.openrouter.provider.sort must be one of ${OPENROUTER_SORTS.join(' | ')}`);
      provider.sort = p.sort;
    }
    if (Object.keys(provider).length) out.provider = provider;
  }
  return Object.keys(out).length ? out : undefined;
}

export function assertModelUpstream(upstream) {
  if (upstream === undefined || upstream === null) return undefined;
  if (typeof upstream !== 'object' || Array.isArray(upstream)) throw new Error('upstream must be an object');
  const provider = typeof upstream.provider === 'string' ? upstream.provider.trim() : '';
  if (!UPSTREAM_PROVIDERS.includes(provider)) {
    throw new Error(`upstream.provider must be one of ${UPSTREAM_PROVIDERS.join(' | ')}`);
  }
  const api = typeof upstream.api === 'string' ? upstream.api.trim() : '';
  if (!UPSTREAM_APIS.includes(api)) throw new Error(`upstream.api must be one of ${UPSTREAM_APIS.join(' | ')}`);
  if (!PROVIDER_APIS[provider].includes(api)) {
    throw new Error(`provider ${provider} cannot be driven through api ${api}; allowed: ${PROVIDER_APIS[provider].join(' | ')}`);
  }
  const model = typeof upstream.model === 'string' ? upstream.model.trim() : '';
  if (!model) throw new Error('upstream.model must be a non-empty string (the id the endpoint expects)');
  const out = { provider, api, model };
  if (upstream.baseUrl !== undefined && upstream.baseUrl !== null && upstream.baseUrl !== '') {
    if (provider === 'copilot') throw new Error('upstream.baseUrl cannot be set for the copilot provider (the host follows the account type)');
    if (!isUpstreamBaseUrl(upstream.baseUrl)) throw new Error('upstream.baseUrl must be an http(s) URL with no query or fragment');
    out.baseUrl = upstream.baseUrl.trim().replace(/\/+$/, '');
  }
  if (upstream.apiKey !== undefined && upstream.apiKey !== null && upstream.apiKey !== '') {
    if (provider === 'copilot') throw new Error('upstream.apiKey cannot be set for the copilot provider (sign in instead)');
    if (typeof upstream.apiKey !== 'string' || !upstream.apiKey.trim()) throw new Error('upstream.apiKey must be a non-empty string or ${VAR}');
    out.apiKey = upstream.apiKey.trim();
  }
  if (upstream.headers !== undefined && upstream.headers !== null) {
    const h = upstream.headers;
    if (typeof h !== 'object' || Array.isArray(h)) throw new Error('upstream.headers must be an object of string values');
    const headers = {};
    for (const [k, v] of Object.entries(h)) {
      if (!HEADER_NAME_RE.test(k)) throw new Error(`upstream.headers: invalid header name ${JSON.stringify(k)}`);
      if (FORBIDDEN_UPSTREAM_HEADERS.has(k.toLowerCase())) throw new Error(`upstream.headers: ${k} is set by the bridge and cannot be overridden`);
      if (typeof v !== 'string' || !v.trim()) throw new Error(`upstream.headers: value for ${JSON.stringify(k)} must be a non-empty string`);
      headers[k] = v.trim();
    }
    if (Object.keys(headers).length) out.headers = headers;
  }
  const caps = assertModelCapabilities(upstream.capabilities);
  if (caps) out.capabilities = caps;
  if (upstream.openrouter !== undefined && upstream.openrouter !== null) {
    if (provider !== 'openai') throw new Error('upstream.openrouter is only for the openai provider (an OpenRouter base URL)');
    const or = assertOpenRouterOptions(upstream.openrouter);
    if (or) out.openrouter = or;
  }
  return out;
}

export const CODEX_UPSTREAM_APIS = Object.freeze(['openai-responses']);

export function codexUpstreamProblem(upstream) {
  if (!upstream) return null;
  if (upstream.provider !== 'openai') return 'a codex model connects to an OpenAI-compatible endpoint only (upstream.provider openai)';
  if (!CODEX_UPSTREAM_APIS.includes(upstream.api)) return 'a codex model speaks the Responses API only (upstream.api openai-responses); codex no longer supports chat completions';
  if (upstream.openrouter) return 'upstream.openrouter is not available on a codex model';
  return null;
}

export function upstreamEnvConflict(env) {
  for (const k of Object.keys(env || {})) if (BRIDGE_ROUTING_KEYS.includes(k)) return k;
  return null;
}

export function bridgeExcludedTools(upstream) {
  return upstream && isTranslatedApi(upstream.api) ? ['WebSearch', 'WebFetch'] : [];
}

export const COPILOT_ACCOUNT_TYPES = Object.freeze(['individual', 'business', 'enterprise', 'ghe-com']);
export const DEFAULT_PROVIDER_CONCURRENCY = Object.freeze({ copilot: 4, openai: 8, anthropic: 8 });
export const MAX_PROVIDER_CONCURRENCY = 64;
