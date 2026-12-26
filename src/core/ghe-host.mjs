import { GHE_COM_ACCOUNT_TYPE, normalizeGheHost, copilotBlockHost } from '../shared/ghe-host.mjs';

export { GHE_COM_ACCOUNT_TYPE, normalizeGheHost, copilotBlockHost };

export function gheUrls(host) {
  if (!host) return { host: 'github.com', web: 'https://github.com', api: 'https://api.github.com' };
  return { host, web: `https://${host}`, api: `https://api.${host}` };
}

export function gheGatewayFallback(host) {
  return `https://copilot-api.${host}`;
}

export function isTenantOrigin(origin, host) {
  const h = normalizeGheHost(host);
  if (!h) return false;
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && u.hostname.endsWith(`.${h}`);
  } catch { return false; }
}

export function gheTenantOfUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return null;
    const direct = normalizeGheHost(u.hostname);
    if (direct) return direct;
    return u.hostname.startsWith('api.') ? normalizeGheHost(u.hostname.slice(4)) : null;
  } catch { return null; }
}

export function gheEgressAllow(host) {
  const h = normalizeGheHost(host);
  return h ? [h, `.${h}`] : [];
}
