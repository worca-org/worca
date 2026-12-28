import { isGeminiBaseUrl, isVertexOpenAiBaseUrl } from '../model-env.mjs';

export const isGemini = (v) => isGeminiBaseUrl(v) || isVertexOpenAiBaseUrl(v);

export const GEMINI_SKIP_SIGNATURE = 'skip_thought_signature_validator';

const MAX_ENTRIES = 5000;

export class ExtraContentStore {
  constructor(max = MAX_ENTRIES) { this.max = max; this.map = new Map(); }
  set(id, extra) {
    if (!id || !extra || typeof extra !== 'object') return;
    this.map.delete(id);
    this.map.set(id, extra);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
  get(id) { return this.map.get(id); }
  get size() { return this.map.size; }
}

export const extraContentStore = new ExtraContentStore();

const hasSignature = (tc) => !!(tc && tc.extra_content && tc.extra_content.google && tc.extra_content.google.thought_signature);

export function adaptGeminiChatBody(body) {
  if (!body || !Array.isArray(body.messages)) return body;
  let changed = false;
  const messages = body.messages.map((m) => {
    if (!m || m.role !== 'assistant' || !Array.isArray(m.tool_calls) || !m.tool_calls.length || m.tool_calls.some(hasSignature)) return m;
    changed = true;
    const [first, ...rest] = m.tool_calls;
    const google = { ...(first.extra_content && first.extra_content.google), thought_signature: GEMINI_SKIP_SIGNATURE };
    return { ...m, tool_calls: [{ ...first, extra_content: { ...first.extra_content, google } }, ...rest] };
  });
  return changed ? { ...body, messages } : body;
}
