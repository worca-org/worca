import { isTenantOrigin, gheTenantOfUrl } from '../core/ghe-host.mjs';
import {
  githubHeaders, isGithubCopilotOrigin, readGithubRefusal, githubReasonText, copilotRefusalText,
  GITHUB_API, GITHUB_BASE, GITHUB_CLIENT_ID, GITHUB_SCOPES,
} from '../core/bridge/providers/copilot.mjs';
import { scrubText } from './scrub.mjs';

export const DEFAULT_EXCHANGE_URL = `${GITHUB_API}/copilot_internal/v2/token`;
const REFRESH_MARGIN_MS = 60_000;

export const isCopilotHost = isGithubCopilotOrigin;

export function copilotHostCheck(tenant) {
  return (origin) => isCopilotHost(origin) || (!!tenant && isTenantOrigin(origin, tenant));
}

export function createCopilotExchange({ fetchImpl = globalThis.fetch, exchangeUrl = DEFAULT_EXCHANGE_URL, now = Date.now, defaultHost = 'https://api.githubcopilot.com', allowHost = isCopilotHost, log = () => {} } = {}) {
  const cache = new Map();
  const githubHost = gheTenantOfUrl(exchangeUrl) || 'github.com';
  return {
    async token(githubToken, { force = false, phase = 'stored' } = {}) {
      const hit = cache.get(githubToken);
      if (!force && hit && hit.expiresAt - REFRESH_MARGIN_MS > now()) return hit;
      const res = await fetchImpl(exchangeUrl, { headers: githubHeaders(githubToken) });
      if (!res.ok) {
        cache.delete(githubToken);
        if (res.status !== 401 && res.status !== 403) throw Object.assign(new Error(`the Copilot token exchange failed (HTTP ${res.status})`), { status: res.status });
        const github = await readGithubRefusal(res);
        try { log(scrubText(`copilot: token exchange ${exchangeUrl} answered ${res.status}: ${github.message || 'no reason'}`, [githubToken])); } catch {}
        const reason = githubReasonText(github);
        const text = phase === 'stored'
          ? `GitHub refused the sign-in (${res.status}): sign in to Copilot again${reason ? ` (${reason})` : ''}`
          : copilotRefusalText({ host: githubHost, status: res.status, github, via: phase === 'sign-in' ? 'sign-in' : 'token' });
        throw Object.assign(new Error(text), { status: res.status, code: 'AUTH', host: githubHost, github });
      }
      const j = await res.json();
      if (!j || typeof j.token !== 'string') throw new Error('the Copilot token exchange returned no token');
      let host = defaultHost;
      const api = j.endpoints && typeof j.endpoints.api === 'string' ? j.endpoints.api.replace(/\/+$/, '') : null;
      if (api && allowHost(api)) host = new URL(api).origin;
      const expiresAt = Number.isFinite(j.expires_at) ? j.expires_at * 1000 : now() + 25 * 60_000;
      const v = { token: j.token, host, expiresAt };
      cache.set(githubToken, v);
      return v;
    },
    invalidate(githubToken) { cache.delete(githubToken); },
  };
}

export async function startDeviceFlow({ fetchImpl = globalThis.fetch, baseUrl = GITHUB_BASE, clientId = GITHUB_CLIENT_ID, scope = GITHUB_SCOPES } = {}) {
  const res = await fetchImpl(`${baseUrl}/login/device/code`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, ...(scope ? { scope } : {}) }),
  });
  if (!res.ok) throw new Error(`GitHub device sign-in failed (HTTP ${res.status})`);
  const j = await res.json();
  if (!j.device_code || !j.user_code) throw new Error('GitHub returned no device code');
  return { deviceCode: j.device_code, userCode: j.user_code, verificationUri: j.verification_uri || `${baseUrl}/login/device`, interval: Number(j.interval) || 5, expiresIn: Number(j.expires_in) || 900 };
}

export async function pollDeviceFlow(deviceCode, { fetchImpl = globalThis.fetch, baseUrl = GITHUB_BASE, clientId = GITHUB_CLIENT_ID } = {}) {
  const res = await fetchImpl(`${baseUrl}/login/oauth/access_token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
  });
  const j = await res.json().catch(() => ({}));
  if (j.access_token) {
    return {
      token: j.access_token,
      ...(j.refresh_token ? { refreshToken: j.refresh_token } : {}),
      ...(Number.isFinite(j.expires_in) ? { expiresIn: j.expires_in } : {}),
    };
  }
  if (j.error === 'authorization_pending' || j.error === 'slow_down') return { pending: true, slowDown: j.error === 'slow_down' };
  return { error: j.error_description || j.error || `HTTP ${res.status}` };
}

export function parseGithubSecret(secret) {
  const s = String(secret || '');
  if (s.startsWith('{')) {
    try { const j = JSON.parse(s); if (typeof j.t === 'string') return { token: j.t, refreshToken: j.r || null, expiresAt: Number(j.e) || null }; } catch {}
  }
  return { token: s, refreshToken: null, expiresAt: null };
}

export function githubSecretOf({ token, refreshToken = null, expiresIn = null }, now = Date.now()) {
  return refreshToken ? JSON.stringify({ t: token, r: refreshToken, e: expiresIn ? now + expiresIn * 1000 : null }) : token;
}

export async function refreshGithubToken({ refreshToken, clientId, clientSecret, fetchImpl = globalThis.fetch, baseUrl = GITHUB_BASE, now = Date.now() }) {
  if (!clientSecret) throw new Error('the GitHub sign-in expired and the broker has no client secret to renew it: sign in again');
  const res = await fetchImpl(`${baseUrl}/login/oauth/access_token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken }),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.access_token) throw new Error(`GitHub would not renew the sign-in (${j.error || `HTTP ${res.status}`}): sign in again`);
  return githubSecretOf({ token: j.access_token, refreshToken: j.refresh_token || refreshToken, expiresIn: j.expires_in }, now);
}
