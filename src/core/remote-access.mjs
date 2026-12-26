import fs from 'node:fs';
import os from 'node:os';
import dns from 'node:dns';
import { createAccessVerifier, normalizeTeamDomain } from './cf-access.mjs';
import { createIssuerVerifier, normalizeIssuer } from './issuer-jwt.mjs';
import { envOptIn } from './model-env.mjs';

export const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const LOOPBACK_BINDS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const HOST_ENTRY_RE = /^\.?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

export function hostnameOf(value) {
  if (!value) return null;
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return null;
  }
}

export function parseAllowedHosts(value) {
  const hosts = [];
  const invalid = [];
  for (const raw of String(value || '').split(',')) {
    const h = raw.trim().toLowerCase();
    if (!h) continue;
    if (!HOST_ENTRY_RE.test(h) || h === '.') invalid.push(raw.trim());
    else if (!hosts.includes(h)) hosts.push(h);
  }
  return { hosts, invalid };
}

export const ISSUER_TOKEN_HEADER = 'x-worca-identity';

export function readRemoteAccessConfig(env = process.env) {
  const { hosts, invalid } = parseAllowedHosts(env.WORCA_ALLOWED_HOSTS);
  const teamDomain = normalizeTeamDomain(env.WORCA_CF_ACCESS_TEAM_DOMAIN);
  const aud = String(env.WORCA_CF_ACCESS_AUD || '').trim();
  const access = teamDomain || aud ? { provider: 'cloudflare-access', teamDomain, aud } : null;
  const issuer = normalizeIssuer(env.WORCA_IDENTITY_ISSUER);
  let issuerCfg = null;
  if (issuer) {
    const audience = parseAllowedHosts(env.WORCA_IDENTITY_AUDIENCE).hosts;
    issuerCfg = {
      provider: 'issuer',
      issuer,
      jwksUrl: String(env.WORCA_IDENTITY_JWKS_URL || '').trim() || `${issuer}/.well-known/jwks.json`,
      audience: audience.length ? audience : hosts.filter((h) => !h.startsWith('.') && !LOCAL_HOSTNAMES.has(h)),
    };
  }
  return {
    allowedHosts: hosts,
    invalidHosts: invalid,
    identity: access || issuerCfg,
    conflictingIdentity: !!(access && issuerCfg),
    insecureNoIdentity: envOptIn('WORCA_INSECURE_NO_IDENTITY_CHECK', env),
  };
}

function secureUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL_HOSTNAMES.has(u.hostname));
  } catch {
    return false;
  }
}

export function isRemoteMode(cfg) {
  return cfg.allowedHosts.some((h) => !LOCAL_HOSTNAMES.has(h));
}

export function checkRemoteAccessConfig(cfg, { bindHost = '127.0.0.1', gateways = [] } = {}) {
  const errors = [];
  const warnings = [];
  if (cfg.invalidHosts.length) {
    errors.push(`WORCA_ALLOWED_HOSTS has invalid entries: ${cfg.invalidHosts.join(', ')} (use hostnames like worca-01.example.com or .example.com, no scheme or port)`);
  }
  if (cfg.conflictingIdentity) {
    errors.push('both WORCA_CF_ACCESS_* and WORCA_IDENTITY_ISSUER are set: configure one identity check, not two');
  }
  if (cfg.identity?.provider === 'issuer') {
    const id = cfg.identity;
    if (!secureUrl(id.issuer)) errors.push('WORCA_IDENTITY_ISSUER must be an https URL (http only for localhost)');
    if (!secureUrl(id.jwksUrl)) errors.push('WORCA_IDENTITY_JWKS_URL must be an https URL (http only for localhost)');
    if (!id.audience.length) errors.push('WORCA_IDENTITY_ISSUER is set but there is no audience: set WORCA_IDENTITY_AUDIENCE or an exact host in WORCA_ALLOWED_HOSTS');
    // Why: Instances of one issuer share a domain: a suffix entry would let
    // the pages of every other instance call this one.
    const suffixes = cfg.allowedHosts.filter((h) => h.startsWith('.'));
    if (suffixes.length) errors.push(`WORCA_ALLOWED_HOSTS: with WORCA_IDENTITY_ISSUER, list exact hosts only (remove ${suffixes.join(', ')})`);
  } else if (cfg.identity) {
    if (!cfg.identity.teamDomain) errors.push('WORCA_CF_ACCESS_AUD is set but WORCA_CF_ACCESS_TEAM_DOMAIN is not');
    if (!cfg.identity.aud) errors.push('WORCA_CF_ACCESS_TEAM_DOMAIN is set but WORCA_CF_ACCESS_AUD is not');
  }
  const remote = isRemoteMode(cfg);
  if (remote && !cfg.identity && !cfg.insecureNoIdentity) {
    errors.push('WORCA_ALLOWED_HOSTS is set but no identity check is configured: set WORCA_CF_ACCESS_TEAM_DOMAIN and WORCA_CF_ACCESS_AUD (or WORCA_IDENTITY_ISSUER), or set WORCA_INSECURE_NO_IDENTITY_CHECK=1 if a proxy you trust is the only way in');
  }
  if (remote && !cfg.identity && cfg.insecureNoIdentity) {
    warnings.push('WORCA_INSECURE_NO_IDENTITY_CHECK=1: worca checks no identity; anyone who reaches it controls this machine');
  }
  if (cfg.identity && cfg.insecureNoIdentity) {
    warnings.push(`WORCA_INSECURE_NO_IDENTITY_CHECK is ignored: ${identityLabel(cfg.identity)} is configured and enforced`);
  }
  if (cfg.identity && !remote) {
    const vars = cfg.identity.provider === 'issuer' ? 'WORCA_IDENTITY_ISSUER' : 'WORCA_CF_ACCESS_*';
    warnings.push(`${vars} is set but WORCA_ALLOWED_HOSTS is empty: only localhost requests are accepted`);
  }
  if (!LOOPBACK_BINDS.has(String(bindHost).toLowerCase()) && !remote) {
    const via = gateways.length ? ` or through Docker's gateway (${gateways.join(', ')})` : '';
    warnings.push(`listening on ${bindHost} but WORCA_ALLOWED_HOSTS is empty: only connections from this machine${via} are answered, every other caller gets a 403`);
  }
  return { errors, warnings };
}

export function identityLabel(identity) {
  if (!identity) return 'no identity check';
  return identity.provider === 'issuer' ? 'an identity issuer check' : 'a Cloudflare Access check';
}

export function createHostGuard(allowedHosts = []) {
  const listed = (h) => allowedHosts.some((a) => (a.startsWith('.') ? h.endsWith(a) : h === a));
  const allowed = (name) => {
    if (!name) return false;
    const h = name.toLowerCase();
    return LOCAL_HOSTNAMES.has(h) || listed(h);
  };
  const originOk = (origin, host) => {
    let u;
    try { u = new URL(origin); } catch { return false; }
    if (u.host.toLowerCase() === String(host || '').toLowerCase()) return true;
    return listed(u.hostname.toLowerCase());
  };
  return function isAllowedRequest(req) {
    if (!allowed(hostnameOf(req.headers.host))) return false;
    const origin = req.headers.origin;
    if (origin && !originOk(origin, req.headers.host)) return false;
    return true;
  };
}

export function isInContainer(req, ifaces) {
  return isThisBox(req, ifaces) && LOCAL_HOSTNAMES.has(hostnameOf(req.headers.host));
}

export function isThisBox(req, ifaces) {
  return isLoopbackPeer(req?.socket?.remoteAddress) || isPeerThisMachine(req, ifaces);
}

const unmapV4 = (a) => String(a || '').replace(/^::ffff:/i, '').toLowerCase();

export function isLoopbackPeer(address) {
  const a = unmapV4(address);
  return a === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}

// Why: Only the default route counts: a VPN or a second network names a LAN router, whose callers are not Docker's.
export function routeGateways(table) {
  const out = [];
  for (const line of String(table || '').split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    const [dest, hex, flags, mask] = [f[1], f[2], parseInt(f[3], 16), f[7]];
    if (!/^0+$/.test(dest || '-') || !/^0+$/.test(mask || '-') || (flags & 3) !== 3) continue;
    if (!/^[0-9a-f]{8}$/i.test(hex || '') || /^0+$/.test(hex)) continue;
    const ip = [6, 4, 2, 0].map((i) => parseInt(hex.slice(i, i + 2), 16)).join('.');
    if (!out.includes(ip)) out.push(ip);
  }
  return out;
}

export function readRouteGateways(read = () => fs.readFileSync('/proc/net/route', 'utf8')) {
  try { return routeGateways(read()); } catch { return []; }
}

// Why: On an open bind anyone can send "Host: localhost", so the address of the caller has to be checked as well.
export function createPeerGuard(cfg, { gateways = [], relays = null } = {}) {
  if (isRemoteMode(cfg)) return () => true;
  const trusted = new Set(gateways.map(unmapV4));
  return (req) => {
    const peer = req?.socket?.remoteAddress;
    return isLoopbackPeer(peer) || trusted.has(unmapV4(peer)) || !!relays?.has(unmapV4(peer));
  };
}

export function watchRelayPeers(env = process.env, { lookup, intervalMs = 15_000 } = {}) {
  const hosts = String(env.WORCA_UI_RELAY || '').split(',').map((s) => s.trim()).filter(Boolean);
  let addrs = new Set();
  if (!hosts.length) return { has: () => false, stop: () => {} };
  const look = lookup || ((h) => dns.promises.lookup(h, { all: true }));
  const refresh = async () => {
    const next = new Set();
    // Why: The relay may not be up yet: a failed lookup that gets out of here would end the server.
    for (const h of hosts) { try { for (const r of await look(h)) next.add(unmapV4(r.address)); } catch {} }
    addrs = next;
  };
  refresh();
  // Why: A restarted relay gets a new address: looked up only once, the new
  // relay stays shut out and the old address trusted.
  const t = setInterval(refresh, intervalMs);
  t.unref?.();
  return { has: (a) => addrs.has(unmapV4(a)), stop: () => clearInterval(t), refresh };
}
export function isPeerThisMachine(req, ifaces) {
  ifaces ??= os.networkInterfaces();
  const peer = unmapV4(req?.socket?.remoteAddress);
  if (!peer) return false;
  for (const list of Object.values(ifaces || {})) for (const i of list || []) if (unmapV4(i?.address) === peer) return true;
  return false;
}

export function createIdentityCheck(cfg, { fetchImpl, now } = {}) {
  if (!cfg.identity) return null;
  if (cfg.identity.provider === 'cloudflare-access') {
    const verify = createAccessVerifier({ teamDomain: cfg.identity.teamDomain, aud: cfg.identity.aud, fetchImpl, now });
    return (req) => verify(req.headers['cf-access-jwt-assertion']);
  }
  if (cfg.identity.provider === 'issuer') {
    const { issuer, jwksUrl, audience } = cfg.identity;
    const verify = createIssuerVerifier({ issuer, jwksUrl, audience, fetchImpl, now });
    return async (req) => {
      const v = req.headers[ISSUER_TOKEN_HEADER];
      const who = await verify(Array.isArray(v) ? v[0] : v);
      return who ? { ...who, provider: 'issuer' } : null;
    };
  }
  throw new Error(`unknown identity provider: ${cfg.identity.provider}`);
}
