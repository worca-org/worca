import { PREDEFINED_LIST_PRICES, CODEX_PRICES, codexCachedRate, listPriceFor } from '../core/list-prices.mjs';

const MAX_LINE = 1 << 20;
const MAX_JSON = 4 << 20;
const EDGE = 64 << 10;

function lastObjectAt(text, key) {
  const at = text.lastIndexOf(`"${key}"`);
  if (at < 0) return null;
  const open = text.indexOf('{', at);
  if (open < 0 || !/^"[^"]*"\s*:\s*$/.test(text.slice(at, open))) return null;
  let depth = 0; let inStr = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (inStr) { if (ch === '\\') i++; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) { try { return JSON.parse(text.slice(open, i + 1)); } catch { return null; } }
  }
  return null;
}

function bigJsonSummary(head, tail) {
  const m = /"model"\s*:\s*"((?:[^"\\]|\\.){1,200})"/.exec(head);
  return { model: m ? m[1] : null, usage: lastObjectAt(tail, 'usage') };
}

export function emptyUsage() {
  return { model: null, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reportedUsd: null };
}

function applyAnthropic(u, obj) {
  if (!obj || typeof obj !== 'object') return;
  const msg = obj.type === 'message_start' ? obj.message : (obj.type === 'message' ? obj : null);
  if (msg) {
    if (msg.model) u.model = msg.model;
    const us = msg.usage || {};
    if (Number.isFinite(us.input_tokens)) u.inputTokens = us.input_tokens;
    if (Number.isFinite(us.output_tokens)) u.outputTokens = us.output_tokens;
    if (Number.isFinite(us.cache_read_input_tokens)) u.cacheReadTokens = us.cache_read_input_tokens;
    if (Number.isFinite(us.cache_creation_input_tokens)) u.cacheWriteTokens = us.cache_creation_input_tokens;
  }
  if (obj.type === 'message_delta' && obj.usage) {
    if (Number.isFinite(obj.usage.output_tokens)) u.outputTokens = obj.usage.output_tokens;
    if (Number.isFinite(obj.usage.input_tokens)) u.inputTokens = obj.usage.input_tokens;
    if (Number.isFinite(obj.usage.cache_read_input_tokens)) u.cacheReadTokens = obj.usage.cache_read_input_tokens;
    if (Number.isFinite(obj.usage.cache_creation_input_tokens)) u.cacheWriteTokens = obj.usage.cache_creation_input_tokens;
  }
}

function applyOpenAI(u, obj) {
  if (!obj || typeof obj !== 'object') return;
  if (obj.model) u.model = obj.model;
  const us = obj.usage || (obj.response && obj.response.usage);
  if (!us || typeof us !== 'object') return;
  const input = us.prompt_tokens ?? us.input_tokens;
  const output = us.completion_tokens ?? us.output_tokens;
  const cached = us.prompt_tokens_details?.cached_tokens ?? us.input_tokens_details?.cached_tokens;
  if (Number.isFinite(input)) u.inputTokens = input - (Number.isFinite(cached) ? Math.min(input, cached) : 0);
  if (Number.isFinite(output)) u.outputTokens = output;
  if (Number.isFinite(cached)) u.cacheReadTokens = Number.isFinite(input) ? Math.min(input, cached) : cached;
  if (Number.isFinite(us.cost)) u.reportedUsd = us.cost;
}

export function createUsageTap(protocol, contentType) {
  const u = emptyUsage();
  const apply = protocol === 'openai' ? applyOpenAI : applyAnthropic;
  const sse = /text\/event-stream/i.test(String(contentType || ''));
  let buf = '';
  let jsonParts = [];
  let jsonLen = 0;
  let head = ''; let tail = '';
  let skipping = false;

  const onLine = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    // Why: A throw in write() or end() escapes the response's event handler and ends the whole broker.
    try { apply(u, JSON.parse(data)); } catch {}
  };

  return {
    write(chunk) {
      const s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (!sse) {
        if (head.length < EDGE) head += s.slice(0, EDGE - head.length);
        tail = (tail + s).slice(-EDGE);
        jsonLen += s.length;
        if (jsonLen <= MAX_JSON) jsonParts.push(s);
        else jsonParts = [];
        return;
      }
      buf += s;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (skipping) { skipping = false; continue; }
        onLine(line);
      }
      if (buf.length > MAX_LINE) { buf = ''; skipping = true; }
    },
    end() {
      if (sse) { if (buf && !skipping) onLine(buf.replace(/\r$/, '')); }
      else if (jsonLen && jsonLen <= MAX_JSON) {
        // Why: A throw here crashes the broker: an upstream may answer 200 with a body that is not JSON.
        try { apply(u, JSON.parse(jsonParts.join(''))); } catch {}
      } else if (jsonLen) {
        const { model, usage } = bigJsonSummary(head, tail);
        if (usage) apply(u, protocol === 'openai' ? { model, usage } : { type: 'message', model, usage });
      }
      jsonParts = [];
      return u;
    },
  };
}

export function listRatesFor(modelId) {
  const anthropic = listPriceFor(modelId);
  if (anthropic) return anthropic;
  const id = typeof modelId === 'string' ? modelId.trim().toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, '') : '';
  const cx = Object.hasOwn(CODEX_PRICES, id) ? CODEX_PRICES[id] : null;
  return cx ? { input: cx[0], output: cx[1], cacheRead: codexCachedRate(cx), cacheWrite: cx[0] } : null;
}

const RATE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];
const ALL_LISTED = [...Object.values(PREDEFINED_LIST_PRICES), ...Object.keys(CODEX_PRICES).map(listRatesFor)];
export const UNPRICED_RATES = Object.freeze(Object.fromEntries(RATE_FIELDS.map((f) => [f, Math.max(...ALL_LISTED.map((r) => r[f] || 0))])));

export function unpricedRates(v) {
  const t = String(v ?? '').trim();
  if (!t) return null;
  const parts = t.split(',').map((x) => x.trim());
  const nums = parts.map(Number);
  if (parts.some((x) => x === '') || nums.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
  if (nums.length === 1 && nums[0] === 0) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  if (nums.length !== 2) return NaN;
  const [input, output] = nums;
  return { input, output, cacheRead: +(input * 0.1).toFixed(6), cacheWrite: +(input * 1.25).toFixed(6) };
}

export function priceUsage(u, unpriced = UNPRICED_RATES) {
  if (Number.isFinite(u.reportedUsd)) return u.reportedUsd;
  const rates = listRatesFor(u.model) || unpriced;
  return ((u.inputTokens || 0) * (rates.input || 0)
    + (u.outputTokens || 0) * (rates.output || 0)
    + (u.cacheReadTokens || 0) * (rates.cacheRead || 0)
    + (u.cacheWriteTokens || 0) * (rates.cacheWrite || 0)) / 1e6;
}

export function requestWithUsage(slot, path, body) {
  if (slot.protocol !== 'openai' || !body.length) return body;
  const responses = /\/responses$/.test(path);
  if (!responses && !/\/chat\/completions$/.test(path)) return body;
  let req;
  try { req = JSON.parse(body.toString('utf8')); } catch { return body; }
  if (!req || typeof req !== 'object' || Array.isArray(req)) return body;
  if (responses) {
    if (req.background != null && req.background !== false) throw Object.assign(new Error('background responses are not supported'), { code: 'E_BACKGROUND' });
    return body;
  }
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  let changed = false;
  if (req.stream != null && req.stream !== false && req.stream_options?.include_usage !== true) {
    req.stream_options = { ...obj(req.stream_options), include_usage: true };
    changed = true;
  }
  if ((slot.id === 'openrouter' || new URL(slot.upstream).hostname === 'openrouter.ai') && req.usage?.include !== true) {
    req.usage = { ...obj(req.usage), include: true };
    changed = true;
  }
  return changed ? Buffer.from(JSON.stringify(req)) : body;
}
