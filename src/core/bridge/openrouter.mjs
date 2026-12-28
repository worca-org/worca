import { isOpenRouterBaseUrl } from '../model-env.mjs';

export const isOpenRouter = isOpenRouterBaseUrl;

export const OPENROUTER_HEADERS = Object.freeze({
  'HTTP-Referer': 'https://worca.dev',
  'X-Title': 'Worca',
  'X-OpenRouter-Title': 'Worca',
  'X-OpenRouter-Categories': 'cloud-agent,cli-agent',
});

export function adaptOpenRouterChatBody(body, upstream = {}) {
  const out = { ...body };
  if (out.reasoning_effort) {
    out.reasoning = { effort: out.reasoning_effort };
    delete out.reasoning_effort;
  }
  if (out.max_completion_tokens !== undefined) {
    out.max_tokens = out.max_completion_tokens;
    delete out.max_completion_tokens;
  }
  out.usage = { include: true };
  const or = upstream && upstream.openrouter;
  if (or && Array.isArray(or.models) && or.models.length) out.models = [...or.models];
  if (or && or.provider && typeof or.provider === 'object') out.provider = { ...or.provider };
  return out;
}
