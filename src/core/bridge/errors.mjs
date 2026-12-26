import { redactHead } from '../ask/redact.mjs';

export const PAYLOAD_CEILING_BYTES = 2_500_000;

export const PROMPT_TOO_LONG = 'prompt is too long';

const CONTEXT_RE = /context.?length|too long|maximum context|token limit|exceeds? .*tokens|too many tokens|request too large|payload too large|exceeds the context window/i;

export function anthropicError(status, type, message) {
  return { status, body: { type: 'error', error: { type, message: String(message || type) } } };
}

const MESSAGE_MAX = 500;

function rawProviderText(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const j = JSON.parse(raw);
    const e = j && (j.error || j);
    if (e && typeof e === 'object' && typeof e.message === 'string') return e.message;
    if (typeof e === 'string') return e;
  } catch {}
  return raw.trim();
}

export function sayEmptyAccount(message, error) {
  const text = String(message);
  if (![error?.code, error?.type].includes('insufficient_quota') || text.includes('insufficient_quota')) return text;
  return `${text} (insufficient_quota)`;
}

export function upstreamMessage(text) {
  if (!text) return '';
  try {
    const j = JSON.parse(text);
    const e = j && (j.error || j);
    if (e && typeof e === 'object') {
      const base = e.message || e.msg || e.code || '';
      const raw = rawProviderText(e.metadata && e.metadata.raw);
      const joined = raw && raw !== base ? (base ? `${base}: ${raw}` : raw) : String(base);
      return sayEmptyAccount(redactHead(joined || JSON.stringify(e), MESSAGE_MAX), e);
    }
    if (typeof e === 'string') return redactHead(e, MESSAGE_MAX);
  } catch {}
  return redactHead(text, MESSAGE_MAX);
}

function routerMetadata(text) {
  try {
    const m = JSON.parse(text)?.error?.metadata;
    if (!m || typeof m !== 'object') return {};
    const h = m.headers && typeof m.headers === 'object' ? m.headers : {};
    const resetRaw = Object.entries(h).find(([k]) => k.toLowerCase() === 'x-ratelimit-reset')?.[1];
    const reset = Number(resetRaw);
    return {
      providerName: typeof m.provider_name === 'string' ? m.provider_name : '',
      limitSource: typeof m.limit_source === 'string' ? m.limit_source : '',
      resetAt: Number.isFinite(reset) && reset > 1e12 ? new Date(reset).toISOString() : '',
    };
  } catch { return {}; }
}

export function upstreamCode(text) {
  if (!text) return '';
  try {
    const j = JSON.parse(text);
    const e = j && (j.error || j);
    return e && typeof e === 'object' && typeof e.code === 'string' ? e.code : '';
  } catch { return ''; }
}

const NO_IMAGE_INPUT_RE = /no endpoints found that support image input/i;

const UNSUPPORTED_API_RE = /not accessible via the \/(chat\/completions|responses) endpoint|does not support (the )?Responses API/i;

export function unsupportedApiFix(provider) {
  return provider === 'copilot'
    ? 'this model needs a different API: re-import it (Models › Providers › GitHub Copilot › Import models) or change its API in the model editor'
    : 'this model needs a different API: change its API in the model editor';
}

const AUTH_403_RE = /\b(api[ _-]?key|token|credential|unauthori[sz]ed|authenticat|invalid key|expired|revoked|sign(ed)? ?in|log(ged)? ?in)/i;

const CONTEXT_CODES = new Set(['context_length_exceeded', 'model_max_prompt_tokens_exceeded']);

export function isContextOverflow(code, message) {
  return CONTEXT_CODES.has(String(code || '')) || CONTEXT_RE.test(String(message || ''));
}

const OTHER_FAILURE_RE = /rate.?limit|quota|server_error|overloaded|unavailable|timed? ?out|timeout|per min(ute)?\b|\bTPM\b/i;

export function isFailedResponseOverflow(code, message) {
  const c = String(code || '');
  const m = String(message || '');
  if (CONTEXT_CODES.has(c)) return true;
  return !OTHER_FAILURE_RE.test(c) && !OTHER_FAILURE_RE.test(m) && CONTEXT_RE.test(m);
}

export function mapUpstreamError(status, text, { provider = 'upstream', retryAfter } = {}) {
  const msg = upstreamMessage(text);
  const who = provider;
  if (/^worca-broker:/.test(msg)) {
    const type = /quota reached|not allowed/.test(msg) ? 'permission_error' : 'authentication_error';
    return anthropicError(status === 429 ? 429 : 403, status === 429 ? 'rate_limit_error' : type, msg);
  }
  if (status === 403 && /[a-z]{3}/i.test(msg) && !AUTH_403_RE.test(msg)) {
    return anthropicError(400, 'invalid_request_error', `${who}: refused (403): ${msg}`);
  }
  if (status === 401 || status === 403) {
    return anthropicError(401, 'authentication_error', `${who}: authentication failed (${status})${msg ? `: ${msg}` : ''}`);
  }
  if (status === 429) {
    const { providerName, limitSource, resetAt } = routerMetadata(text);
    const via = providerName ? ` via ${providerName}` : '';
    const source = limitSource ? ` [${limitSource}]` : '';
    const reset = resetAt ? ` resets ${resetAt}` : '';
    const e = anthropicError(429, 'rate_limit_error', `${who}: rate limited (429)${via}${msg ? `: ${msg}` : ''}${source}${reset}`);
    if (retryAfter) e.headers = { 'retry-after': String(retryAfter) };
    return e;
  }
  if (status === 413 || (status === 400 && isContextOverflow(upstreamCode(text), msg))) {
    return anthropicError(400, 'invalid_request_error', PROMPT_TOO_LONG);
  }
  if (status === 404 && NO_IMAGE_INPUT_RE.test(msg)) {
    return anthropicError(400, 'invalid_request_error', `${who}: this model takes no images; import the model again (Models › Providers › Import models) or save it with Vision off in the model editor`);
  }
  if (status >= 400 && status < 500 && (upstreamCode(text) === 'unsupported_api_for_model' || UNSUPPORTED_API_RE.test(msg))) {
    return anthropicError(400, 'invalid_request_error', `${who}: ${(msg || 'the model is not served through this API').replace(/\.\s*$/, '')}; ${unsupportedApiFix(who)}`);
  }
  if (status === 404) {
    return anthropicError(400, 'invalid_request_error', `${who}: model or endpoint not found (404)${msg ? `: ${msg}` : ''}`);
  }
  if (status >= 400 && status < 500) {
    return anthropicError(400, 'invalid_request_error', `${who}: request rejected (${status})${msg ? `: ${msg}` : ''}`);
  }
  if (status === 503 || status === 529) {
    return anthropicError(529, 'overloaded_error', `${who}: overloaded (${status})${msg ? `: ${msg}` : ''}`);
  }
  return anthropicError(502, 'api_error', `${who}: upstream error (${status})${msg ? `: ${msg}` : ''}`);
}

export function mapNetworkError(err, { provider = 'upstream' } = {}) {
  const name = err && err.name;
  if (name === 'AbortError') return anthropicError(499, 'api_error', `${provider}: request aborted`);
  if (name === 'TimeoutError') return anthropicError(504, 'api_error', `${provider}: upstream timed out`);
  const detail = err && (err.cause && err.cause.message || err.message) || String(err);
  return anthropicError(502, 'api_error', `${provider}: endpoint unreachable: ${detail}`);
}

export const bridgeErrors = {
  unauthorized: () => anthropicError(401, 'authentication_error', 'bridge: invalid bearer token'),
  unknownModel: (id) => anthropicError(404, 'not_found_error', `bridge: no bridged model ${JSON.stringify(id)} in the catalog`),
  notSignedIn: (provider, hint) => anthropicError(401, 'authentication_error', `provider ${provider}: not signed in: ${hint}`),
  tooLarge: () => anthropicError(400, 'invalid_request_error', PROMPT_TOO_LONG),
  badJson: () => anthropicError(400, 'invalid_request_error', 'bridge: request body is not JSON'),
  unsupported: (message) => anthropicError(400, 'invalid_request_error', message),
  notFound: () => anthropicError(404, 'not_found_error', 'bridge: unknown route'),
};
