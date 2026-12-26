import { isLocalBaseUrl, isGeminiBaseUrl, isQwenBaseUrl } from '../../model-env.mjs';
import { isOpenRouter } from '../openrouter.mjs';

const SERVERS = Object.freeze({
  'llama.cpp': 'llama.cpp', ollama: 'Ollama', lmstudio: 'LM Studio', vllm: 'vLLM', openrouter: 'OpenRouter', gemini: 'Google Gemini',
  qwen: 'Alibaba Model Studio', 'openai-compatible': 'OpenAI-compatible',
});
const HOSTED = new Set(['openrouter', 'gemini', 'qwen']);
const ID_PREFIX = Object.freeze({ 'llama.cpp': 'llama', ollama: 'ollama', lmstudio: 'lmstudio', vllm: 'vllm', openrouter: 'openrouter', gemini: 'google', qwen: 'dashscope', 'openai-compatible': 'local' });

export { isOpenRouter };

export function endpointIdPrefix(server, baseUrl) {
  if (server !== 'openai-compatible') return ID_PREFIX[server] || 'local';
  if (isLocalBaseUrl(baseUrl)) return 'local';
  let host = '';
  try { host = new URL(String(baseUrl || '').trim()).hostname.toLowerCase(); } catch { return 'local'; }
  const labels = host.split('.').filter(Boolean);
  if (labels.length < 2) return 'local';
  while (labels.length > 2 && ['api', 'www', 'llm', 'inference'].includes(labels[0])) labels.shift();
  return (labels[0] || '').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16) || 'remote';
}
export const MIN_PIPELINE_WINDOW = 65536;
const DEFAULT_TIMEOUT_MS = 10_000;

export function endpointRoot(baseUrl) {
  return String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

const num = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const has = (list, name) => Array.isArray(list) && list.includes(name);
export function slugModelId(id) {
  const base = String(id || '').split(/[\\/]/).pop().replace(/\.gguf$/i, '');
  return base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'model';
}
const GB = (n) => (num(n) ? `${(n / 1e9).toFixed(1)} GB` : null);

async function json(f, url, { timeoutMs, headers = {}, body = null } = {}) {
  try {
    const r = await f(url, {
      ...(body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } } : { headers }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

function llamaModels(list, props) {
  const caps = (props && props.chat_template_caps) || {};
  const modal = (props && props.modalities) || {};
  const rows = Array.isArray(list && list.data) ? list.data : [];
  const slots = num(props && props.total_slots);
  return rows.map((m) => {
    const meta = m.meta || {};
    return {
      id: String(m.id ?? props?.model_alias ?? ''),
      name: String(m.id ?? props?.model_alias ?? ''),
      kind: 'llm',
      servedContext: num(meta.n_ctx),
      trainedContext: num(meta.n_ctx_train),
      toolCalls: caps.supports_tools === true || caps.supports_tool_calls === true,
      vision: typeof modal.vision === 'boolean' ? modal.vision : null,
      reasoning: caps.supports_reasoning_effort === true,
      loaded: true,
      detail: [meta.ftype, meta.n_params ? `${(meta.n_params / 1e9).toFixed(0)}B` : null, slots > 1 ? `${slots} slots` : null].filter(Boolean).join(' · ') || null,
    };
  }).filter((m) => m.id);
}

function ollamaModels(tags, ps) {
  const loaded = new Map((Array.isArray(ps && ps.models) ? ps.models : []).map((m) => [String(m.name ?? m.model), num(m.context_length)]));
  return (Array.isArray(tags && tags.models) ? tags.models : []).map((m) => {
    const id = String(m.name ?? m.model ?? '');
    const d = m.details || {};
    const caps = m.capabilities;
    return {
      id,
      name: id,
      kind: has(caps, 'embedding') ? 'embedding' : 'llm',
      servedContext: loaded.get(id) ?? null,
      trainedContext: num(d.context_length),
      toolCalls: has(caps, 'tools'),
      vision: Array.isArray(caps) ? caps.includes('vision') : null,
      reasoning: has(caps, 'thinking'),
      loaded: loaded.has(id),
      detail: [d.parameter_size, d.quantization_level, GB(m.size)].filter(Boolean).join(' · ') || null,
    };
  }).filter((m) => m.id);
}

function lmStudioModels(list) {
  return (Array.isArray(list && list.data) ? list.data : []).map((m) => {
    const type = String(m.type || '');
    return {
      id: String(m.id ?? ''),
      name: String(m.id ?? ''),
      kind: type === 'embeddings' ? 'embedding' : 'llm',
      servedContext: num(m.loaded_context_length),
      trainedContext: num(m.max_context_length),
      toolCalls: type === 'llm' || type === 'vlm',
      vision: type === 'vlm' ? true : type === 'llm' ? false : null,
      reasoning: false,
      loaded: m.state === 'loaded',
      detail: [m.quantization, m.arch, m.publisher].filter(Boolean).join(' · ') || null,
    };
  }).filter((m) => m.id);
}

function openAiModels(list) {
  return (Array.isArray(list && list.data) ? list.data : []).map((m) => ({
    id: String(m.id ?? ''),
    name: String(m.id ?? ''),
    kind: 'llm',
    servedContext: num(m.max_model_len),
    trainedContext: null,
    toolCalls: null,
    vision: null,
    reasoning: null,
    loaded: null,
    detail: typeof m.owned_by === 'string' && m.owned_by ? m.owned_by : null,
  })).filter((m) => m.id);
}

function perMillion(v) {
  const n = Number.parseFloat(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1e12) / 1e6;
}

function openRouterPricing(p) {
  if (!p || typeof p !== 'object') return null;
  const input = perMillion(p.prompt); const output = perMillion(p.completion);
  if (input === null || output === null) return null;
  const cacheRead = perMillion(p.input_cache_read); const cacheWrite = perMillion(p.input_cache_write);
  if (!input && !output && !cacheRead && !cacheWrite) return { free: true };
  return { perMtok: { input, output, ...(cacheRead ? { cacheRead } : {}), ...(cacheWrite ? { cacheWrite } : {}) } };
}

const money = (n) => `$${Number(n.toFixed(2))}`;

const GEMINI_NOT_CHAT_RE = /embedding|imagen|veo|-tts|-image|aqa|lyria|-live-/i;

function geminiModels(list) {
  return (Array.isArray(list && list.models) ? list.models : [])
    .filter((m) => m && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => {
      const id = String(m.name || '').replace(/^models\//, '');
      return {
        id,
        name: String(m.displayName || id),
        kind: GEMINI_NOT_CHAT_RE.test(id) ? 'other' : 'llm',
        servedContext: num(m.inputTokenLimit),
        trainedContext: null,
        maxOutputTokens: num(m.outputTokenLimit),
        toolCalls: null,
        vision: null,
        reasoning: m.thinking === true,
        loaded: null,
        detail: typeof m.description === 'string' && m.description ? m.description.slice(0, 120) : null,
      };
    }).filter((m) => m.id);
}

function openRouterModels(list) {
  return (Array.isArray(list && list.data) ? list.data : []).map((m) => {
    const arch = m.architecture || {};
    const top = m.top_provider || {};
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    const outputs = Array.isArray(arch.output_modalities) ? arch.output_modalities : ['text'];
    const pricing = openRouterPricing(m.pricing);
    const ctx = num(top.context_length) ?? num(m.context_length);
    return {
      id: String(m.id ?? ''),
      name: String(m.name || m.id || ''),
      kind: outputs.includes('text') ? 'llm' : 'other',
      servedContext: ctx,
      trainedContext: null,
      maxOutputTokens: num(top.max_completion_tokens),
      toolCalls: params.includes('tools'),
      vision: Array.isArray(arch.input_modalities) ? arch.input_modalities.includes('image') : null,
      reasoning: params.includes('reasoning') || params.includes('reasoning_effort'),
      loaded: null,
      pricing,
      free: !!(pricing && pricing.free),
      detail: !pricing ? 'variable price' : pricing.free ? 'free' : `${money(pricing.perMtok.input)} / ${money(pricing.perMtok.output)} per M`,
    };
  }).filter((m) => m.id);
}

function warningsFor(server, models, props) {
  const w = [];
  if (server === 'ollama') {
    w.push('Ollama serves a 4096-token window by default, whatever the model was trained for: start it with OLLAMA_CONTEXT_LENGTH=65536 (or set num_ctx on the model) and load the model, then re-import — otherwise set the prompt limit by hand to what it really serves.');
  }
  if (server === 'llama.cpp') {
    const slots = num(props && props.total_slots);
    if (slots > 1) w.push(`llama-server is serving ${slots} slots in parallel; the window shown is what ONE request gets, which may be less than the -c you passed.`);
  }
  if (server === 'lmstudio' && models.some((m) => m.kind !== 'embedding' && !m.servedContext)) {
    w.push('LM Studio reports a model\'s real window only while it is loaded; for the others the number shown is what the model supports, and the prompt limit is left unset.');
  }
  if (server === 'openrouter' && models.some((m) => m.free)) {
    w.push(':free models run on a pool OpenRouter shares with every user: while it is busy EVERY request gets a 429, however few you send — Max concurrent requests cannot help. For pipelines use the paid variant, add your own provider key on OpenRouter (BYOK), or give the model a fallback in its Connection.');
  }
  if (server === 'gemini' || server === 'qwen') {
    w.push(`${SERVERS[server]} bills every call: imported models carry no price, so their cost shows as not verified until you set one on each.`);
  }
  if ((server === 'openai-compatible' || server === 'qwen') && models.every((m) => !m.servedContext)) {
    w.push('This endpoint does not report context windows. Set each model\'s prompt limit by hand after importing.');
  }
  const small = models.filter((m) => m.kind !== 'embedding' && m.servedContext && m.servedContext < MIN_PIPELINE_WINDOW);
  if (small.length) w.push(`${small.length === 1 ? 'One model serves' : `${small.length} models serve`} less than ${MIN_PIPELINE_WINDOW} tokens — a pipeline thrashes the CLI's auto-compact below that.`);
  return w;
}

export async function listEndpointModels(baseUrl, { apiKey = '', fetch: f = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, realBaseUrl = null } = {}) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('baseUrl is required');
  const root = endpointRoot(base);
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  const opt = { timeoutMs, headers };
  let server = 'openai-compatible';
  let models = [];
  let props = null;

  // Why: A broker slot's address hides OpenRouter: judged by it, paid models are imported as free.
  if (isOpenRouter(realBaseUrl || base)) {
    const list = await json(f, `${base}/models`, opt);
    if (!list) throw new Error(`no OpenAI-compatible model list at ${base}/models. Is the base URL right?`);
    models = openRouterModels(list);
    models.sort((a, b) => (Number(b.kind === 'llm') - Number(a.kind === 'llm')) || a.id.localeCompare(b.id));
    return { server: 'openrouter', serverLabel: SERVERS.openrouter, baseUrl: base, models, warnings: warningsFor('openrouter', models, null) };
  }

  if (isGeminiBaseUrl(realBaseUrl || base)) {
    const native = realBaseUrl ? null : await json(f, `${new URL(base).origin}/v1beta/models?pageSize=1000`, { timeoutMs, headers: apiKey ? { 'x-goog-api-key': apiKey } : {} });
    models = geminiModels(native);
    if (!models.length) {
      const list = await json(f, `${base}/models`, opt);
      if (!list) throw new Error(`no model list at ${base}/models. Check the base URL and the API key (an AI Studio key)`);
      models = openAiModels(list).map((m) => ({ ...m, id: m.id.replace(/^models\//, ''), name: m.id.replace(/^models\//, ''), detail: null }));
    }
    models.sort((a, b) => (Number(b.kind === 'llm') - Number(a.kind === 'llm')) || a.id.localeCompare(b.id));
    return { server: 'gemini', serverLabel: SERVERS.gemini, baseUrl: base, models, warnings: warningsFor('gemini', models, null) };
  }
  if (isQwenBaseUrl(realBaseUrl || base)) {
    const list = await json(f, `${base}/models`, opt);
    if (!list) throw new Error(`no model list at ${base}/models. Check the base URL (international or mainland China) and the API key`);
    models = openAiModels(list).map((m) => ({ ...m, detail: null }));
    models.sort((a, b) => a.id.localeCompare(b.id));
    return { server: 'qwen', serverLabel: SERVERS.qwen, baseUrl: base, models, warnings: warningsFor('qwen', models, null) };
  }

  const props0 = await json(f, `${root}/props`, opt);
  if (props0 && (props0.default_generation_settings || props0.chat_template_caps)) {
    server = 'llama.cpp';
    props = props0;
    models = llamaModels(await json(f, `${base}/models`, opt), props0);
    if (!models.length) {
      const n = num(props0.default_generation_settings && props0.default_generation_settings.n_ctx);
      const id = String(props0.model_alias || props0.model_path || '').split(/[\\/]/).pop();
      if (id) models = [{ id, name: id, kind: 'llm', servedContext: n, trainedContext: null, toolCalls: props0.chat_template_caps?.supports_tools === true, vision: typeof props0.modalities?.vision === 'boolean' ? props0.modalities.vision : null, reasoning: false, loaded: true, detail: null }];
    }
  }
  if (!models.length) {
    const tags = await json(f, `${root}/api/tags`, opt);
    if (tags && Array.isArray(tags.models)) {
      server = 'ollama';
      models = ollamaModels(tags, await json(f, `${root}/api/ps`, opt));
    }
  }
  if (!models.length) {
    const lms = await json(f, `${root}/api/v0/models`, opt);
    if (lms && Array.isArray(lms.data) && lms.data.some((m) => m && m.type)) {
      server = 'lmstudio';
      models = lmStudioModels(lms);
    }
  }
  if (!models.length) {
    const list = await json(f, `${base}/models`, opt);
    if (!list) throw new Error(`no OpenAI-compatible model list at ${base}/models. Is the server running, and is the base URL right?`);
    models = openAiModels(list);
    if (models.some((m) => m.servedContext)) server = 'vllm';
  }
  models.sort((a, b) => (Number(b.kind !== 'embedding') - Number(a.kind !== 'embedding')) || (Number(b.loaded === true) - Number(a.loaded === true)) || a.id.localeCompare(b.id));
  return { server, serverLabel: SERVERS[server], baseUrl: base, models, warnings: warningsFor(server, models, props) };
}

export function catalogEntryForEndpointModel(m, { server = 'openai-compatible', baseUrl, providerBaseUrl = '', apiKey = '' } = {}) {
  const window = num(m.servedContext);
  const outCap = num(m.maxOutputTokens);
  const capabilities = {
    ...(m.toolCalls === true || m.toolCalls === false ? { toolCalls: m.toolCalls } : {}),
    ...(m.vision === true || m.vision === false ? { vision: m.vision } : {}),
    ...(m.reasoning === true ? { reasoning: true } : {}),
    ...(window ? { maxPromptTokens: window } : {}),
    ...(outCap && window && outCap <= window / 2 ? { maxOutputTokens: outCap } : {}),
  };
  const own = String(baseUrl || '').replace(/\/+$/, '');
  const provider = String(providerBaseUrl || '').replace(/\/+$/, '');
  const hosted = HOSTED.has(server);
  const stem = hosted ? String(m.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'model' : slugModelId(m.id);
  const cost = hosted ? (m.pricing || undefined) : { free: true };
  return {
    id: `${endpointIdPrefix(server, own)}-${stem}`,
    label: `${m.name || m.id} (${SERVERS[server] || 'local'})`,
    ...(m.reasoning === true ? {} : { efforts: ['medium'] }),
    upstream: {
      provider: 'openai', api: 'openai-chat', model: m.id,
      ...(own && (own !== provider || isOpenRouter(own)) ? { baseUrl: own } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(Object.keys(capabilities).length ? { capabilities } : {}),
    },
    ...(cost ? { cost } : {}),
  };
}

export function importableModel(m) {
  if (!m || m.kind === 'embedding') return { ok: false, why: 'an embedding model, not a chat model' };
  if (m.kind === 'other') return { ok: false, why: 'does not reply in text, so not a chat model' };
  if (m.toolCalls === false) return { ok: false, why: 'no tool calls, and a pipeline agent cannot run without them' };
  return { ok: true };
}
