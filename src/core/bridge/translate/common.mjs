import { Buffer } from 'node:buffer';
import { REASONING_EFFORT_LEVELS } from '../../model-env.mjs';

export const SERVER_TOOL_RE = /^(web_search|web_fetch|computer|text_editor|bash|code_execution|memory)(_\d{8})?$/;

export function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n\n');
}

export function imageUrl(block) {
  const src = (block && block.source) || {};
  if (src.type === 'base64' && src.media_type && src.data) return `data:${src.media_type};base64,${src.data}`;
  if (src.type === 'url' && typeof src.url === 'string') return src.url;
  return null;
}

export function flattenToolResult(content, caps, warn) {
  if (typeof content === 'string') return { text: content, imageUrls: [] };
  if (!Array.isArray(content)) return { text: content == null ? '' : String(content), imageUrls: [] };
  const texts = [];
  const imageUrls = [];
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
    else if (b.type === 'tool_reference') texts.push(`Tool loaded: ${b.tool_name || b.name || 'unknown'}`);
    else if (b.type === 'image') {
      if (caps.vision === false) { warn('image'); texts.push('[image omitted: model has no vision]'); }
      else { const u = imageUrl(b); if (u) imageUrls.push(u); else warn('image'); }
    } else warn(b.type);
  }
  return { text: texts.join('\n\n'), imageUrls };
}

export function referencedToolNames(messages) {
  const referenced = new Set();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (!b || b.type !== 'tool_result' || !Array.isArray(b.content)) continue;
      for (const r of b.content) if (r && r.type === 'tool_reference' && r.tool_name) referenced.add(String(r.tool_name));
    }
  }
  return referenced;
}

export function budgetToReasoningEffort(budget) {
  const n = Number(budget);
  if (!Number.isFinite(n) || n <= 0) return 'medium';
  if (n < 4000) return 'low';
  if (n < 16000) return 'medium';
  return 'high';
}

const REQUESTABLE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export function requestedEffort(body) {
  if (!body || typeof body !== 'object') return null;
  let effort = null;
  if (body.thinking && typeof body.thinking === 'object' && body.thinking.type === 'enabled') {
    effort = budgetToReasoningEffort(body.thinking.budget_tokens);
  }
  const oc = body.output_config;
  if (oc && typeof oc === 'object' && typeof oc.effort === 'string' && REQUESTABLE_EFFORTS.has(oc.effort)) effort = oc.effort;
  return effort;
}

const DEFAULT_EFFORT_MAP = { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' };

export function mapEffort(requested, capabilities = {}) {
  if (!requested) return null;
  const listed = capabilities && Array.isArray(capabilities.reasoningEfforts) ? capabilities.reasoningEfforts : [];
  const levels = REASONING_EFFORT_LEVELS.filter((e) => e !== 'none' && listed.includes(e));
  if (!levels.length) return DEFAULT_EFFORT_MAP[requested] || 'medium';
  const want = REASONING_EFFORT_LEVELS.indexOf(requested);
  const atOrBelow = levels.filter((e) => REASONING_EFFORT_LEVELS.indexOf(e) <= want);
  return atOrBelow.length ? atOrBelow[atOrBelow.length - 1] : levels[0];
}

export function messageStart(id, model) {
  return {
    event: 'message_start',
    data: {
      type: 'message_start',
      message: {
        id, type: 'message', role: 'assistant', model, content: [],
        stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    },
  };
}

export const CHAT_REASONING_SIGNATURE = 'worca.rsn.chat.v1';

export function chatReasoningText(m) {
  if (!m || typeof m !== 'object') return '';
  if (typeof m.reasoning === 'string' && m.reasoning) return m.reasoning;
  if (typeof m.reasoning_content === 'string' && m.reasoning_content) return m.reasoning_content;
  if (Array.isArray(m.reasoning_details)) {
    let s = '';
    for (const d of m.reasoning_details) {
      if (!d || typeof d !== 'object') continue;
      if (d.type === 'reasoning.text' && typeof d.text === 'string') s += d.text;
      else if (d.type === 'reasoning.summary' && typeof d.summary === 'string') s += d.summary;
    }
    return s;
  }
  return '';
}

const MARKER_PREFIX = 'worca.rsn.v1.';

export function encodeReasoningMarker(upstreamModel, encrypted) {
  return `${MARKER_PREFIX}${Buffer.from(String(upstreamModel || ''), 'utf8').toString('base64url')}.${encrypted}`;
}

export function decodeReasoningMarker(s) {
  if (typeof s !== 'string' || !s.startsWith(MARKER_PREFIX)) return null;
  const rest = s.slice(MARKER_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot === rest.length - 1) return null;
  const model = Buffer.from(rest.slice(0, dot), 'base64url').toString('utf8');
  if (!model) return null;
  return { model, encrypted: rest.slice(dot + 1) };
}
