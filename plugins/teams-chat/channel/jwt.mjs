import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

const OPENID_METADATA_URL = 'https://login.botframework.com/v1/.well-known/openidconfiguration';
const EXPECTED_ISSUER = 'https://api.botframework.com';
const CLOCK_SKEW_SEC = 300;
const JWKS_TTL_MS = 24 * 60 * 60 * 1000;
const JWKS_STALE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
const KID_REFRESH_MIN_MS = 5 * 60 * 1000;

const b64urlToBuf = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export function decodeJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    return {
      header: JSON.parse(b64urlToBuf(parts[0]).toString('utf8')),
      payload: JSON.parse(b64urlToBuf(parts[1]).toString('utf8')),
      signed: `${parts[0]}.${parts[1]}`,
      signature: b64urlToBuf(parts[2]),
    };
  } catch {
    return null;
  }
}

export function createJwtValidator({ appId, fetchFn = globalThis.fetch, now = Date.now }) {
  let keys = null;
  let fetchedAt = 0;
  let lastMissFetch = 0;

  async function loadKeys(force = false) {
    if (!force && keys && now() - fetchedAt < JWKS_TTL_MS) return keys;
    const metaRes = await fetchFn(OPENID_METADATA_URL);
    if (!metaRes.ok) throw new Error(`openid metadata fetch failed: HTTP ${metaRes.status}`);
    const meta = await metaRes.json();
    const jwksRes = await fetchFn(meta.jwks_uri);
    if (!jwksRes.ok) throw new Error(`jwks fetch failed: HTTP ${jwksRes.status}`);
    const jwks = await jwksRes.json();
    // Why: An empty or broken key list must not replace the good keys: every message would get a 401.
    const next = new Map();
    for (const jwk of jwks.keys || []) {
      if (!jwk.kid) continue;
      try { next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' })); }
      // Why: One key that Node cannot read must not throw here, or every message gets a 401.
      catch {}
    }
    if (!next.size) throw new Error('jwks contained no usable keys');
    keys = next;
    fetchedAt = now();
    return keys;
  }

  return {
    async validate(authHeader, activityServiceUrl) {
      const m = /^Bearer\s+(.+)$/i.exec(String(authHeader || ''));
      if (!m) return { ok: false, reason: 'missing bearer token' };
      const jwt = decodeJwt(m[1]);
      if (!jwt) return { ok: false, reason: 'malformed token' };
      if (jwt.header.alg !== 'RS256') return { ok: false, reason: `unexpected alg ${jwt.header.alg}` };

      let byKid;
      try { byKid = await loadKeys(); } catch (err) {
        // Why: Without this limit a long outage would keep keys that Microsoft has withdrawn trusted.
        if (!keys || now() - fetchedAt > JWKS_STALE_MAX_MS) {
          return { ok: false, reason: `jwks unavailable: ${err.message}` };
        }
        byKid = keys;
      }
      let key = byKid.get(jwt.header.kid);
      if (!key && now() - lastMissFetch > KID_REFRESH_MIN_MS) {
        // Why: Without the throttle anyone could make this public webhook refetch the keys on every request.
        lastMissFetch = now();
        try { byKid = await loadKeys(true); } catch {}
        key = byKid.get(jwt.header.kid);
      }
      if (!key) return { ok: false, reason: 'unknown signing key' };
      if (!cryptoVerify('RSA-SHA256', Buffer.from(jwt.signed), key, jwt.signature)) {
        return { ok: false, reason: 'bad signature' };
      }

      const p = jwt.payload;
      const nowSec = Math.floor(now() / 1000);
      if (p.iss !== EXPECTED_ISSUER) return { ok: false, reason: 'bad issuer' };
      if (p.aud !== appId) return { ok: false, reason: 'bad audience' };
      if (!Number.isFinite(p.exp)) return { ok: false, reason: 'missing or non-numeric exp' };
      if (nowSec > p.exp + CLOCK_SKEW_SEC) return { ok: false, reason: 'token expired' };
      if (p.nbf !== undefined && (!Number.isFinite(p.nbf) || nowSec < p.nbf - CLOCK_SKEW_SEC)) {
        return { ok: false, reason: 'token not yet valid' };
      }
      if (p.serviceurl && activityServiceUrl && p.serviceurl !== activityServiceUrl) {
        return { ok: false, reason: 'serviceUrl mismatch' };
      }
      return { ok: true, payload: p };
    },
  };
}
