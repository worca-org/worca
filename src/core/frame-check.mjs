import { request as httpRequest } from 'node:http';
import { isIP } from 'node:net';
import { isLoopbackName } from '../shared/preview-url.mjs';
import { framingRefused } from './preview-proxy.mjs';
import { checkWebUrl, guardedLookup, httpsTransport, isBlockedAddress } from './ask/web-fetch.mjs';
import { PRIVATE_SUFFIX_RE } from './tab-tools.mjs';

export const FRAME_CHECK_LIMITS = Object.freeze({ timeoutMs: 4000, maxRedirects: 3, okTtlMs: 60 * 60_000, unknownTtlMs: 60_000,
  cacheMax: 500, inflightMax: 16 });
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const HEADERS = Object.freeze({ 'user-agent': 'Mozilla/5.0 (compatible; worca frame check)', accept: 'text/html,*/*;q=0.5' });

export function checkTarget(u) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'scheme';
  if (u.username || u.password) return 'login';
  if (u.port) return 'port';
  const h = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!h || isLoopbackName(h)) return 'loopback';
  if (isIP(h)) return isBlockedAddress(h) ? 'private-address' : null;
  if (!h.includes('.') || PRIVATE_SUFFIX_RE.test(h)) return 'private-name';
  return null;
}

function httpTransport({ url, method, signal, lookup, headers }) {
  return new Promise((resolve, reject) => {
    // Why: Never the shared agent: it may go through a proxy, which resolves
    // the name itself and skips the address check.
    const req = httpRequest(url, { method, headers, lookup, signal, agent: false }, (res) => {
      resolve({ status: res.statusCode || 0, headers: res.headers, destroy: () => res.destroy() });
    });
    req.on('error', reject);
    req.end();
  });
}
export function defaultTransport(o) {
  return o.url.protocol === 'https:' ? httpsTransport({ ...o, env: {} }) : httpTransport(o);
}

export function createFrameCheck({ transport = defaultTransport, lookup = guardedLookup, now = () => Date.now(), limits = FRAME_CHECK_LIMITS,
  proxied = () => false } = {}) {
  const cache = new Map();
  const inflight = new Map();

  async function probe(start, pageOrigins, signal, policy) {
    let u = start;
    for (let hop = 0; hop <= limits.maxRedirects; hop += 1) {
      const why = checkTarget(u);
      if (why) return { framable: null, reason: why };
      if (policy && hop > 0) {
        try { checkWebUrl(u.href, policy.allowedDomains, { redirect: true }); } catch { return { framable: null, reason: 'not-allowlisted' }; }
      }
      let res = await transport({ url: u, method: 'HEAD', signal, lookup, headers: { ...HEADERS } });
      try {
        if (res.status === 405 || res.status === 501) {
          res.destroy();
          res = await transport({ url: u, method: 'GET', signal, lookup, headers: { ...HEADERS } });
        }
        if (REDIRECTS.has(res.status) && res.headers.location) {
          let next;
          try { next = new URL(String(res.headers.location), u); } catch { return { framable: null, reason: 'bad-redirect' }; }
          u = next;
          continue;
        }
        const refused = framingRefused(res.headers || {}, pageOrigins);
        return refused ? { framable: false, reason: refused } : { framable: true, reason: null };
      } finally { res.destroy(); }
    }
    return { framable: null, reason: 'redirects' };
  }

  return {
    async check(raw, { pageOrigins = [], policy = null } = {}) {
      let u;
      try { u = new URL(String(raw)); } catch { return { framable: null, reason: 'bad-url' }; }
      if (policy) {
        if (policy.enabled !== true) return { framable: null, reason: 'web-off' };
        try { checkWebUrl(u.href, policy.allowedDomains); } catch { return { framable: null, reason: 'not-allowlisted' }; }
      }
      const pre = checkTarget(u);
      if (pre) return { framable: null, reason: pre };
      if (proxied()) return { framable: null, reason: 'proxy' };
      const key = `${u.origin} ${[...pageOrigins].sort().join(' ')} ${policy ? (policy.allowedDomains || []).join(',') : '-'}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < (hit.verdict.framable === null ? limits.unknownTtlMs : limits.okTtlMs)) return { ...hit.verdict, cached: true };
      if (inflight.has(key)) return inflight.get(key);
      if (inflight.size >= limits.inflightMax) return { framable: null, reason: 'busy' };
      const p = (async () => {
        let verdict;
        const ctl = new AbortController();
        const signal = ctl.signal;
        const timer = setTimeout(() => ctl.abort(new DOMException('The frame check timed out', 'TimeoutError')), limits.timeoutMs);
        const deadline = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
        deadline.catch(() => {});
        try { verdict = await Promise.race([probe(u, pageOrigins, signal, policy), deadline]); }
        catch (e) {
          verdict = { framable: null, reason: e?.code === 'EWORCA_BLOCKED' ? 'private-address'
            : e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'network' };
        } finally { clearTimeout(timer); }
        cache.delete(key);
        cache.set(key, { at: now(), verdict });
        while (cache.size > limits.cacheMax) cache.delete(cache.keys().next().value);
        return verdict;
      })();
      inflight.set(key, p);
      try { return await p; } finally { inflight.delete(key); }
    },
  };
}
