import { createHash } from 'node:crypto';
import { asPersonMode, readGithubCredentials } from './github-credentials.mjs';
import { loadAppConfig, appBotLogin } from './github-app.mjs';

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
    if (src.asPerson) {
      const l = await safe(() => userLogin?.('person', repo));
      if (l) logins.add(l);
      complete = false;
    }
    const value = { logins: [...logins], complete: complete && logins.size > 0 };
    cache.set(key, { value, until: now() + (value.complete ? ttlMs : retryMs) });
    return value;
  };
}

export function createGithubOwnIdentity({ ghApi, env = process.env, appLogin = null, now = Date.now } = {}) {
  return createOwnIdentityResolver({
    now,
    source: () => {
      const c = readGithubCredentials(env);
      const id = createHash('sha256').update([c.mode, c.read || '', c.write || '', env.WORCA_GH_APP_ID || '', env.WORCA_GH_APP_INSTALLATION_ID || ''].join('|')).digest('hex').slice(0, 16);
      return { mode: c.mode, asPerson: !!asPersonMode(env), id };
    },
    userLogin: async (role, repo) => {
      const person = role === 'person';
      const r = await ghApi({ role: person ? 'write' : role, repo, path: 'user', asPerson: person });
      return r?.ok ? r.json?.login || null : null;
    },
    appLogin: appLogin || (async () => { const cfg = loadAppConfig(env); return cfg ? appBotLogin(cfg) : null; }),
  });
}
