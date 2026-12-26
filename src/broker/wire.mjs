export const MAX_REQUEST_BYTES = 32 << 20;
export const UPSTREAM_IDLE_MS = 10 * 60_000;
export const CLIENT_DRAIN_MS = 60_000;

const REQUEST_HEADER_ALLOW = new Set([
  'content-type', 'accept', 'anthropic-version', 'anthropic-beta', 'user-agent', 'openai-beta',
  'http-referer', 'x-title', 'x-openrouter-title', 'x-openrouter-categories',
]);
const REQUEST_HEADER_ALLOW_PREFIX = ['x-stainless-'];
const RESPONSE_HEADER_ALLOW = new Set(['content-type', 'request-id', 'x-request-id', 'retry-after']);
const RESPONSE_HEADER_ALLOW_PREFIX = ['anthropic-ratelimit-', 'x-ratelimit-'];

export function upstreamRequestHeaders(incoming, extra = []) {
  const out = {};
  for (const [k, v] of Object.entries(incoming || {})) {
    const key = k.toLowerCase();
    if (REQUEST_HEADER_ALLOW.has(key) || REQUEST_HEADER_ALLOW_PREFIX.some((p) => key.startsWith(p)) || (extra && extra.includes(key))) out[key] = v;
  }
  out['accept-encoding'] = 'identity';
  return out;
}

export function agentResponseHeaders(incoming) {
  const out = {};
  for (const [k, v] of Object.entries(incoming || {})) {
    const key = k.toLowerCase();
    if (RESPONSE_HEADER_ALLOW.has(key) || RESPONSE_HEADER_ALLOW_PREFIX.some((p) => key.startsWith(p))) out[key] = v;
  }
  return out;
}

export const OAUTH_BETA = 'oauth-2025-04-20';

export function mergeBetas(...lists) {
  const out = [];
  for (const l of lists) for (const b of String(l || '').split(',').map((s) => s.trim()).filter(Boolean)) if (!out.includes(b)) out.push(b);
  return out.join(',');
}
