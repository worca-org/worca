// src/broker/usage-meter.mjs
// The upstream's own token counts in a model reply, read as the reply streams past: Anthropic Messages, OpenAI Responses
// and Chat Completions, as SSE or one JSON body. Usage comes in the result `usage` shape (input_tokens, …, cache_creation),
// not the broker tap's (usage.mjs emptyUsage), which keeps its own framing. Node-only; the relay's meter
// (src/core/exec-env/relay-usage.mjs) builds on it.

export const MAX_JSON = 4 << 20;    // a non-streamed reply bigger than this is not metered (the CLI streams)
const MAX_LINE = 1 << 20;    // an SSE line longer than this is skipped (usage frames are small)
const FIELDS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'];
const EPHEMERAL = ['ephemeral_5m_input_tokens', 'ephemeral_1h_input_tokens'];
export const count = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
export const emptyUsage = () => ({ ...Object.fromEntries(FIELDS.map((k) => [k, 0])), cache_creation: Object.fromEntries(EPHEMERAL.map((k) => [k, 0])) });

/** Copy the known token counts of `src` over `dst` (a field `src` lacks keeps its value): message_delta repeats them. */
function overlay(dst, src) {
  if (!src || typeof src !== 'object') return dst;
  for (const k of FIELDS) if (Number.isFinite(src[k])) dst[k] = count(src[k]);
  if (src.cache_creation && typeof src.cache_creation === 'object') {
    dst.cache_creation ||= {};
    for (const k of EPHEMERAL) if (Number.isFinite(src.cache_creation[k])) dst.cache_creation[k] = count(src.cache_creation[k]);
  }
  return dst;
}

export function addInto(total, usage) {
  for (const k of FIELDS) total[k] += count(usage[k]);
  for (const k of EPHEMERAL) total.cache_creation[k] += count(usage.cache_creation?.[k]);
}

/** Anthropic Messages: SSE frames (message_start, message_delta, message_stop) or one JSON message. */
export function anthropicParser(commit) {
  let cur = null;
  const finish = () => { if (cur) { commit(cur.model, cur.usage); cur = null; } };
  return {
    frame(ev) {
      if (ev?.type === 'message_start') { finish(); cur = { model: String(ev.message?.model || ''), usage: overlay(emptyUsage(), ev.message?.usage) }; }
      else if (ev?.type === 'message_delta' && cur) overlay(cur.usage, ev.usage);
      else if (ev?.type === 'message_stop') finish();
    },
    json(m) { if (m?.type === 'message') commit(String(m.model || ''), overlay(emptyUsage(), m.usage)); },
    end: finish,
  };
}

/** An OpenAI usage object (Responses: input_tokens/output_tokens; Chat Completions: prompt_tokens/completion_tokens;
 *  cached reads under *_tokens_details.cached_tokens, which the input count includes) in the result `usage` shape. */
export function openaiUsage(u) {
  const input = count(u?.input_tokens ?? u?.prompt_tokens);
  const cached = Math.min(input, count(u?.input_tokens_details?.cached_tokens ?? u?.prompt_tokens_details?.cached_tokens));
  return { ...emptyUsage(), input_tokens: input - cached, cache_read_input_tokens: cached, output_tokens: count(u?.output_tokens ?? u?.completion_tokens) };
}

/** OpenAI Responses (codex, copilot): the terminal response.completed / .incomplete / .failed frame carries the usage. */
export function responsesParser(commit) {
  const take = (r) => { if (r?.usage && typeof r.usage === 'object') commit(String(r.model || ''), openaiUsage(r.usage)); };
  return {
    frame(ev) { if (/^response\.(completed|incomplete|failed)$/.test(String(ev?.type || ''))) take(ev.response); },
    json(m) { if (m?.object === 'response') take(m); },
    end() {},
  };
}

/** OpenAI Chat Completions (copilot): the usage rides the last chunk (or the one JSON completion). */
export function chatParser(commit) {
  let last = null;
  return {
    frame(ev) { if (ev?.usage && typeof ev.usage === 'object') last = { model: String(ev.model || ''), usage: openaiUsage(ev.usage) }; },
    json(m) { if (m?.object === 'chat.completion' && m.usage) commit(String(m.model || ''), openaiUsage(m.usage)); },
    end() { if (last) { commit(last.model, last.usage); last = null; } },
  };
}

/** One text reply's meter for `parser`: `push(chunk)` the upstream bytes as they arrive, `end()` once. An SSE stream
 *  (the CLIs' calls) or one JSON body; anything else (count_tokens, a reply it cannot parse) reports nothing. Never throws. */
export function textMeter(parser) {
  const decoder = new TextDecoder();
  let mode = null; let buf = ''; let skipping = false; let done = false;
  const onLine = (line) => {
    if (!line.startsWith('data:')) return;
    try { parser.frame(JSON.parse(line.slice(5))); } catch { /* not a JSON frame ([DONE]) */ }
  };
  const take = (text, final) => {
    if (mode === null) {
      const t = text.trimStart();
      if (!t) return;
      mode = t[0] === '{' ? 'json' : 'sse';
    }
    if (mode === 'json') {
      buf += text;
      if (buf.length > MAX_JSON) { done = true; buf = ''; return; }
      if (final) { try { parser.json(JSON.parse(buf)); } catch { /* not one message */ } }
      return;
    }
    buf += text;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      if (skipping) { skipping = false; continue; }
      onLine(line);
    }
    if (buf.length > MAX_LINE) { buf = ''; skipping = true; }
    if (final) { if (!skipping) onLine(buf); buf = ''; parser.end(); }
  };
  return {
    push(chunk) { if (!done) { try { take(decoder.decode(chunk, { stream: true }), false); } catch { done = true; } } },
    end() { if (!done) { done = true; try { take(decoder.decode(), true); } catch { /* nothing more to meter */ } } },
  };
}
