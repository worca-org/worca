// src/broker/wire.mjs
// What a model call may carry between an agent and its provider, and for how long: the size and time limits, the header
// allowlists and the Claude subscription's beta header. The broker (service.mjs) and Worca's model relay
// (src/core/exec-env/model-relay.mjs, relay-route.mjs) keep to the same rules. No imports, so that using them never loads
// the broker's vault, tokens or limits into the Worca server.

export const MAX_REQUEST_BYTES = 32 << 20;
export const UPSTREAM_IDLE_MS = 10 * 60_000;
// A client that stops reading a streamed answer this long is treated as gone: the rest is read and booked.
export const CLIENT_DRAIN_MS = 60_000;

const REQUEST_HEADER_ALLOW = new Set([
  'content-type', 'accept', 'anthropic-version', 'anthropic-beta', 'user-agent', 'openai-beta',
  'http-referer', 'x-title', 'x-openrouter-title', 'x-openrouter-categories',
]);
const REQUEST_HEADER_ALLOW_PREFIX = ['x-stainless-'];
const RESPONSE_HEADER_ALLOW = new Set(['content-type', 'request-id', 'x-request-id', 'retry-after']);
const RESPONSE_HEADER_ALLOW_PREFIX = ['anthropic-ratelimit-', 'x-ratelimit-'];

/** Headers copied from the agent's request to the upstream: an allowlist (plus the slot's own), never a denylist. */
export function upstreamRequestHeaders(incoming, extra = []) {
  const out = {};
  for (const [k, v] of Object.entries(incoming || {})) {
    const key = k.toLowerCase();
    if (REQUEST_HEADER_ALLOW.has(key) || REQUEST_HEADER_ALLOW_PREFIX.some((p) => key.startsWith(p)) || (extra && extra.includes(key))) out[key] = v;
  }
  // The usage tap reads the body as it streams: ask for it uncompressed.
  out['accept-encoding'] = 'identity';
  return out;
}

/** Headers copied from the upstream's response back to the agent. */
export function agentResponseHeaders(incoming) {
  const out = {};
  for (const [k, v] of Object.entries(incoming || {})) {
    const key = k.toLowerCase();
    if (RESPONSE_HEADER_ALLOW.has(key) || RESPONSE_HEADER_ALLOW_PREFIX.some((p) => key.startsWith(p))) out[key] = v;
  }
  return out;
}

/** The beta header a Claude subscription (OAuth) token needs on every API call. */
export const OAUTH_BETA = 'oauth-2025-04-20';

/** Comma-joined betas without duplicates. Pure. */
export function mergeBetas(...lists) {
  const out = [];
  for (const l of lists) for (const b of String(l || '').split(',').map((s) => s.trim()).filter(Boolean)) if (!out.includes(b)) out.push(b);
  return out.join(',');
}
