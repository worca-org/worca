export const OWN_IDENTITY_TTL_MS = 3_600_000;
export const OWN_IDENTITY_RETRY_MS = 300_000;
const ROLES = Object.freeze(['read', 'write']);

export function createOwnIdentityResolver({ source, userLogin, appLogin, now = Date.now, ttlMs = OWN_IDENTITY_TTL_MS, retryMs = OWN_IDENTITY_RETRY_MS } = {}) {
  const cache = new Map();
  const safe = async (fn) => { try { const v = await fn(); return typeof v === 'string' && v.trim() ? v.trim() : null; } catch { return null; } };
  return async function resolve(repo) {
    let src;
    try { src = source() || {}; } catch { src = {}; }
    const m = src.mode || 'none';
    const key = `${m}|${src.asPerson ? 'person' : 'own'}|${src.id || ''}|${String(repo || '').toLowerCase()}`;
    const hit = cache.get(key);
    if (hit && now() < hit.until) return hit.value;
    const logins = new Set(); let complete = true;
    if (m === 'app') {
      const l = await safe(() => appLogin?.());
      if (l) logins.add(l); else complete = false;
    } else {
      for (const role of ROLES) {
        const l = await safe(() => userLogin?.(role, repo));
        if (l) logins.add(l); else complete = false;
      }
    }
    if (src.asPerson) complete = false;
    const value = { logins: [...logins], complete: complete && logins.size > 0 };
    cache.set(key, { value, until: now() + (value.complete ? ttlMs : retryMs) });
    return value;
  };
}
