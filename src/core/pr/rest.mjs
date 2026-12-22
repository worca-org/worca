// src/core/pr/rest.mjs
// The one REST client of the pull request adapters that call their host themselves (azure.mjs, bitbucket.mjs,
// bitbucket-server.mjs). It holds what a call to any of them shares: the credential and URL check, the host's limit
// window, the time limit, the kinds of failure and how a lookup or a watch answers one. What a host does its own way
// is handed in, so an adapter keeps its URLs, its words, its fetch (tests script it) and its answers.
import { limitBlocked, noteLimited, RateLimitedError } from '../host-rate-limit.mjs';

export const REST_TIMEOUT_MS = 20_000;

/** An Error with a `kind`: 'auth' | 'network' | 'timeout' | 'failed' (a rate limit is a RateLimitedError). */
export const fail = (kind, message, extra = {}) => Object.assign(new Error(message), { kind, ...extra });

/** A failed lookup: null (a failure reads as "no PR"), or with `strict` the classified error, so the PR status store
 *  never records a failed read as "no PR". A 404 is always null. */
export function lookupFailure(e, strict) {
  if (!strict || e?.status === 404) return null;
  throw e?.kind ? e : fail('failed', e?.message || String(e));
}

/** A failed watch call, in the gh adapter's classes. */
export const watchFailure = (e) => ({ ok: false, class: e?.status === 429 ? 'rate-limit' : e?.kind === 'auth' ? 'auth' : 'failed',
  error: e?.message || String(e) });

/** A best-effort read: `fallback` when it fails. A rate limit is never swallowed: the watcher backs off on it. */
export const optional = (promise, fallback) => promise.catch((e) => { if (e?.status === 429) throw e; return fallback; });

/**
 * The client of one host.
 *   label         the host's name in "<label> unreachable: …"
 *   noCredential  the message without a credential
 *   check(url, env)              throws for a URL this host must never be asked for
 *   limitKey(url)                the limit window a URL counts against
 *   headers({ auth, text, body}) the request's headers, the credential among them
 *   send(url, init, options)     → { res, at }: the call; `at` is the URL that answered, whose window a limit fills.
 *                                `options` are the call's own ones, which this client does not know
 *   refusal(status)              the words when the status alone says the token was refused, else null
 *   ok(res)                      is it an answer?
 *   isLimit(status, json)        is it a rate limit?
 *   limitText                    a host whose 429 needs no word of its body: the words. The window is then recorded
 *                                without waiting for the body
 *   resetHeader                  the header with the reset time (epoch seconds), read after Retry-After; null = none
 *   errorText(status, json)      the words for any other failure
 */
export function createRestClient({
  label, noCredential, check = () => {}, limitKey = (url) => ({ host: new URL(url).host, resource: 'api' }), headers, send,
  refusal, ok = (res) => res.ok, isLimit = (status) => status === 429, limitText = null, resetHeader = null, errorText,
}) {
  /**
   * One call → { status, json } (null for a body that is no JSON), or { status, text } with `text: true`. Throws
   * Error{ kind, status?, body? }. A GET makes no request while the host's limit window is open (`gate: false` for a
   * read inside a write: writes are never held); a rate limit records the window and throws RateLimitedError. The URL is
   * checked before the credential goes into a header. `timeoutMs` bounds the whole call.
   */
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
      if (e?.kind) throw e;   // a refusal of `send` itself (a redirect it does not follow)
      throw fail(e?.name === 'TimeoutError' ? 'timeout' : 'network', `${label} unreachable: ${e?.message || e}`);
    }
    const { status } = res;
    const refused = refusal(status);
    if (refused) throw fail('auth', refused, { status });
    if (limitText && status === 429) throw limited(res, limitKey(at), limitText);
    if (text && res.ok) return { status, text: String(await res.text()) };
    let json = null;
    if (status !== 204) { try { json = await res.json(); } catch { json = null; } }
    if (ok(res)) return { status, json };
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
