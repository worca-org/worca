import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const LOOPBACK = ['localhost', '127.0.0.1', '::1', '[::1]'];

export function loadUndici() {
  try { return require('undici'); } catch { return null; }
}

export function noProxyEntries(env) {
  const listed = [];
  for (const v of [env.no_proxy, env.NO_PROXY]) {
    for (const h of String(v || '').split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!listed.includes(h)) listed.push(h);
    }
  }
  return listed;
}

function noProxyList(env) {
  const listed = noProxyEntries(env);
  return [...listed, ...LOOPBACK.filter((h) => !listed.includes(h))];
}

export function noProxyCovers(host, port, entries) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  for (const raw of entries || []) {
    const e = String(raw).trim().toLowerCase();
    if (e === '*') return true;
    const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(e) || (e.split(':').length === 2 ? /^([^:]+):(\d+)$/.exec(e) : null);
    const name = (m ? m[1] : e).replace(/^\*?\./, '').replace(/\.$/, '');
    if (port != null && m?.[2] && Number(m[2]) !== Number(port)) continue;
    if (name && (h === name || h.endsWith(`.${name}`))) return true;
  }
  return false;
}

export function bypassesProxy(host, port, env = process.env) {
  return noProxyCovers(host, port, noProxyList(env));
}

export function httpsProxyFor(host, { env = process.env, port = 443 } = {}) {
  const proxy = env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY;
  if (!proxy || bypassesProxy(host, port, env)) return null;
  return proxy;
}

export function useEnvProxy({ env = process.env, api, undici } = {}) {
  const none = () => {};
  const proxied = env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY;
  if (!proxied) return { status: 'off', restore: none };
  const noProxy = noProxyList(env).map((e) => e.replace(/^\*\./, '.')).join(',');
  const http = api === undefined ? require('node:http') : api;
  try {
    if (typeof http.setGlobalProxyFromEnv === 'function') {
      const restore = http.setGlobalProxyFromEnv({ ...env, no_proxy: noProxy, NO_PROXY: noProxy });
      return { status: 'on', restore: typeof restore === 'function' ? restore : none };
    }
    const lib = undici === undefined ? loadUndici() : undici;
    if (!lib || typeof lib.EnvHttpProxyAgent !== 'function') return { status: 'unsupported', restore: none };
    const agent = new lib.EnvHttpProxyAgent({
      httpProxy: env.http_proxy || env.HTTP_PROXY,
      httpsProxy: env.https_proxy || env.HTTPS_PROXY,
      noProxy,
    });
    const before = lib.getGlobalDispatcher();
    lib.setGlobalDispatcher(agent);
    return { status: 'on', restore: () => { lib.setGlobalDispatcher(before); agent.close().catch(() => {}); } };
  } catch (err) {
    // Why: Node's message for a bad URL is the whole URL, which can hold the proxy password.
    const error = err && (err.code === 'ERR_PROXY_INVALID_CONFIG' || err.code === 'ERR_INVALID_URL' || err instanceof TypeError)
      ? 'HTTP_PROXY / HTTPS_PROXY is not a valid proxy URL'
      : (err && err.message) || String(err);
    return { status: 'invalid', error, restore: none };
  }
}

export function reinstallEnvProxy(prev, opts = {}) {
  try { prev?.restore?.(); } catch {}
  return useEnvProxy(opts);
}

export function proxyNotice(result) {
  switch (result.status) {
    case 'on': return { level: 'info', text: 'outbound requests use the proxy from HTTP(S)_PROXY (NO_PROXY and loopback go direct)' };
    case 'invalid': return { level: 'warn', text: `proxy: ${result.error}; outbound requests go direct` };
    case 'unsupported': return { level: 'warn', text: `proxy: HTTP(S)_PROXY is set, but Node ${process.version} cannot apply it to fetch; outbound requests go direct` };
    default: return null;
  }
}

export const PROXY_URL_NAMES = Object.freeze(['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']);

// Why: Do not parse here: new URL() finds no login in user:password@host, and a plugin would get it.
export function proxyUrlHasLogin(env = process.env) {
  return PROXY_URL_NAMES.some((k) => String(env[k] || '').includes('@'));
}

const loginBearingProxyVar = (k, v) => /proxy/i.test(k) && !/^no_proxy$/i.test(k) && String(v ?? '').includes('@');

export function withoutProxyLogin(env) {
  const drop = Object.keys(env).filter((k) => loginBearingProxyVar(k, env[k]));
  if (!drop.length) return env;
  const out = { ...env };
  for (const k of drop) delete out[k];
  if (proxyUrlHasLogin(env)) for (const k of PROXY_URL_NAMES) delete out[k];
  return out;
}
