import { limitBlocked, noteLimited, RateLimitedError } from '../host-rate-limit.mjs';

export const REST_TIMEOUT_MS = 20_000;

export const fail = (kind, message, extra = {}) => Object.assign(new Error(message), { kind, ...extra });

export function lookupFailure(e, strict) {
  if (!strict || e?.status === 404) return null;
  throw e?.kind ? e : fail('failed', e?.message || String(e));
}

export const watchFailure = (e) => ({ ok: false, class: e?.status === 429 ? 'rate-limit' : e?.kind === 'auth' ? 'auth' : 'failed',
  error: e?.message || String(e) });

export const optional = (promise, fallback) => promise.catch((e) => { if (e?.status === 429) throw e; return fallback; });

export function createRestClient({
  label, noCredential, check = () => {}, limitKey = (url) => ({ host: new URL(url).host, resource: 'api' }), headers, send,
  refusal, ok = (res) => res.ok, isLimit = (status) => status === 429, limitText = null, resetHeader = null, errorText,
}) {
  async function request(url, { method = 'GET', body, env = process.env, auth, text = false, timeoutMs = REST_TIMEOUT_MS, gate = true, ...options } = {}) {
    if (!auth) throw fail('auth', noCredential);
    check(url, env);
    const key = limitKey(url);
    if (gate && method === 'GET') {
      const blocked = limitBlocked(key);
      if (blocked) throw new RateLimitedError({ ...key, retryAt: blocked.until });
    }
    let res; let at;
    try {
      ({ res, at } = await send(url, {
        method,
        headers: headers({ auth, text, body }),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      }, options));
    } catch (e) {
      if (e?.kind) throw e;
      throw fail(e?.name === 'TimeoutError' ? 'timeout' : 'network', `${label} unreachable: ${e?.message || e}`);
    }
    const { status } = res;
    const refused = refusal(status);
    if (refused) throw fail('auth', refused, { status });
    if (limitText && status === 429) throw limited(res, limitKey(at), limitText);
    if (text && res.ok) return { status, text: String(await res.text()) };
    let json = null;
    if (status !== 204) { try { json = await res.json(); } catch { json = null; } }
    if (ok(res)) return { status, json, headers: res.headers };
    const message = errorText(status, json);
    if (isLimit(status, json)) throw limited(res, limitKey(at), message);
    throw fail(status === 403 ? 'auth' : 'failed', message, { status, body: json });
  }

  function limited(res, key, message) {
    const header = (name) => res.headers?.get?.(name);
    const resetAt = resetHeader ? Number(header(resetHeader) || NaN) * 1000 : null;
    const { until } = noteLimited(key, { retryAfter: header('retry-after'), resetAt });
    return new RateLimitedError({ ...key, retryAt: until, message });
  }

  return { request };
}
