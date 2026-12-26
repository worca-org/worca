import http from 'node:http';
import net from 'node:net';
import { createProxy, readEgressPolicy, normalizeHost } from './egress-proxy.mjs';
import { createUpstreamConnector, resolveUpstream, ProxyCredentials, AUTH_LABELS, PASSWORD_MODES, fixedPortOf, localProxyUrl } from './upstream-proxy.mjs';
import { readProxyLogin, watchProxyLogin, markLoginRejected, redactProxyLine, upstreamEnv, CORPORATE_PROXY_VAR } from './proxy-credentials.mjs';
import { readSettings, readSettingsStrict, networkProxyEnabled, watchSettingsFile, primeSettingsVaultIfEnabled } from './settings.mjs';
import { proxyUrlHasLogin } from './env-proxy.mjs';
import { copilotBlockHost, gheEgressAllow } from './ghe-host.mjs';
import { sidecarConfigured } from './egress-sidecar-client.mjs';

export const EGRESS_PROXY_VAR = 'WORCA_EGRESS_PROXY_URL';

const PROXY_NAMES = ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy'];
const LOOPBACK = '127.0.0.1,localhost,::1';
const OPEN_POLICY = Object.freeze({ mode: 'open', enforced: false, allow: [], deny: [] });

export function copilotTenantAllow(settingsObj) {
  const c = settingsObj && typeof settingsObj === 'object' && settingsObj.providers && typeof settingsObj.providers === 'object'
    ? settingsObj.providers.copilot : null;
  return gheEgressAllow(copilotBlockHost(c));
}

function loginFor(value, upstream) {
  if (typeof value !== 'string' || !value.includes('@')) return false;
  let u;
  try { u = new URL(value.trim()); } catch { return false; }
  return u.protocol === 'http:' && !!u.username
    && normalizeHost(u.hostname) === upstream.host && Number(u.port || 80) === upstream.port;
}

export function egressChildEnv(url, direct = [], { corporate = false } = {}) {
  const noProxy = direct.includes('*') ? '*' : [LOOPBACK, ...direct].join(',');
  const env = { [EGRESS_PROXY_VAR]: url, NO_PROXY: noProxy, no_proxy: noProxy, ...(corporate ? { [CORPORATE_PROXY_VAR]: url } : {}) };
  for (const k of PROXY_NAMES) env[k] = url;
  return env;
}

export function fixedPortError(port, err) {
  const code = err && err.code ? err.code : 'error';
  const why = code === 'EADDRINUSE' ? 'another program already uses that port'
    : code === 'EACCES' ? 'the system does not let Worca use that port (on Windows, check `netsh interface ipv4 show excludedportrange protocol=tcp`)'
      : 'the port cannot be used';
  return Object.assign(new Error(`the local proxy cannot listen on 127.0.0.1:${port}: ${why} (${code}). Free the port or change networkProxy.fixedPort`),
    { code, fixedPort: port });
}

export function isWorcaProxy(port, { timeoutMs = 1000 } = {}) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: localProxyUrl(port) + '/', agent: false, timeout: timeoutMs },
      (res) => { res.resume(); resolve(res.headers['x-worca-proxy'] === 'local'); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.end();
  });
}

function listenOn(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
}

export function inheritsEgressProxy(env = process.env) {
  const url = String(env[EGRESS_PROXY_VAR] || '');
  return !!url && PROXY_NAMES.every((k) => env[k] === url);
}

export function egressSummary(env = process.env) {
  const p = readEgressPolicy(env);
  const deny = p.deny.filter((h) => h !== '.invalid');
  return {
    mode: p.mode,
    enforced: p.enforced,
    ...(p.invalidMode ? { invalidMode: p.invalidMode } : {}),
    allow: p.mode === 'allow' ? p.allow : [],
    deny: p.enforced ? deny : [],
  };
}

export async function startEgressPolicy({ env = process.env, log = () => {}, unref = false,
  settings = readSettings, proxyOn = () => networkProxyEnabled(settings()),
  login = () => readProxyLogin(), loginPollMs = 1000, watchLogin = (fn) => watchProxyLogin(fn, { intervalMs: loginPollMs }),
  markRejected = (id, o) => markLoginRejected(id, o), extraAllow = () => copilotTenantAllow(settings()), vaultSettled = false } = {}) {
  const policy = readEgressPolicy(env);
  const none = async () => {};
  const sidecar = sidecarConfigured(env);
  const asked = !sidecar && !!proxyOn();
  const autoStart = !sidecar && !asked && proxyUrlHasLogin(env) && networkProxyOf(settings()).enabled !== false;
  const corp = asked || autoStart;
  const off = (extra = {}) => ({ status: 'off', policy, ...extra, ...(proxyUrlHasLogin(env) ? { loginWithheld: true } : {}),
    sourceEnv: upstreamEnv(env), close: none });
  if (!policy.enforced && !corp) return off();
  if (inheritsEgressProxy(env)) return { status: 'inherited', policy, url: env[EGRESS_PROXY_VAR], sourceEnv: upstreamEnv(env), close: none };
  const s = corp ? settings() : null;
  if (corp && !vaultSettled) await primeSettingsVaultIfEnabled({ settle: true });
  const saved = corp ? login() : null;
  const np0 = s && typeof s === 'object' ? s.networkProxy : undefined;
  const upstream = corp ? resolveUpstream({ env, settings: autoStart ? viaEnvUrl(np0) : np0, login: saved, anyScheme: autoStart }) : null;
  let upstreamError = upstream && upstream.error ? upstream.error : undefined;
  let usable = upstream && !upstream.error ? upstream : null;
  if (!policy.enforced && !usable) return off(upstreamError ? { upstreamError } : {});
  const makeConnector = (up) => createUpstreamConnector(up, {
    log: (l) => log(`Corporate proxy: ${redactProxyLine(l)}`),
    startTripped: !!(up.login && up.login.rejected),
    onTrip: ({ upstream: label, loginId }) => { if (loginId) markRejected(loginId, { upstream: label }); },
  });
  const limitsOf = (up) => (up ? { connectTimeoutMs: up.timeouts.connectMs, idleTimeoutMs: up.timeouts.idleMs } : {});
  const directOf = (up) => (!policy.enforced && up ? (up.noProxy.all ? ['*'] : up.noProxy.list) : []);
  const isSwappable = (up) => !!up && !PASSWORD_MODES.includes(up.auth) && !['none', ...PASSWORD_MODES].includes(up.requestedAuth);
  let connector = usable ? makeConnector(usable) : null;
  const baseAllow = policy.allow;
  let extraKey = '';
  const setExtraAllow = (list) => {
    const extra = Array.isArray(list) ? list.filter((h) => typeof h === 'string' && h) : [];
    const key = extra.join(',');
    if (key === extraKey) return;
    extraKey = key;
    policy.allow = [...new Set([...baseAllow, ...extra])];
    if (extra.length) log(`Egress: allowing ${extra.join(', ')} for the GitHub Copilot GHE.com tenant (WORCA_EGRESS_DENY still applies)`);
  };
  const allowMode = policy.enforced && policy.mode === 'allow';
  if (allowMode) { try { setExtraAllow(extraAllow()); } catch {} }
  const server = createProxy({
    // Why: The proxy reads this same object: with a copy, a host removed in Settings stays allowed.
    policy: policy.enforced ? policy : OPEN_POLICY,
    connector,
    limits: limitsOf(usable),
    log: (line) => { if (/ DENY /.test(line)) log(line); },
  });
  const fixedPort = corp ? fixedPortOf(s && typeof s === 'object' ? s.networkProxy : undefined) : 0;
  let fixedPortShared = false;
  try {
    try {
      await listenOn(server, fixedPort);
    } catch (err) {
      if (!fixedPort) throw err;
      if (err && err.code === 'EADDRINUSE' && await isWorcaProxy(fixedPort)) {
        fixedPortShared = true;
        await listenOn(server, 0);
      } else throw fixedPortError(fixedPort, err);
    }
  } catch (err) {
    connector?.close();
    if (policy.enforced) throw err;
    return off({ upstreamError: err && err.fixedPort ? err.message : `the local proxy could not start (${err && err.code ? err.code : 'error'})` });
  }
  if (unref) server.unref();
  const port = server.address().port;
  let url = `http://127.0.0.1:${port}`;
  const replacedProxy = !connector && PROXY_NAMES.some((k) => env[k] && env[k] !== url);
  const direct = directOf(usable);
  const credentialed = connector ? Object.keys(env).filter((k) => !PROXY_NAMES.includes(k) && loginFor(env[k], usable)) : [];
  const sourceEnv = upstreamEnv(Object.fromEntries([...PROXY_NAMES, 'NO_PROXY', 'no_proxy', EGRESS_PROXY_VAR]
    .filter((k) => env[k] !== undefined).map((k) => [k, env[k]])));
  Object.assign(env, egressChildEnv(url, direct, { corporate: !!connector }));
  const scrubbedKeys = [];
  for (const k of credentialed) { env[k] = url; scrubbedKeys.push(k); }
  const keyOf = (r) => (r ? `${r.id}|${r.rejected ? r.rejected.at : ''}` : '');
  let currentKey = keyOf(usable && usable.login ? { id: usable.login.id, rejected: usable.login.rejected } : null);
  let lastLoginError = '';
  const reloadLogin = () => {
    if (!connector || !isSwappable(usable)) return false;
    const next = login();
    if (next && next.error) {
      if (next.error !== lastLoginError) log(`Corporate proxy: the saved login cannot be used (${next.error}); keeping the current login`);
      lastLoginError = next.error;
      return false;
    }
    lastLoginError = '';
    const ok = next || null;
    const key = keyOf(ok);
    if (key === currentKey) return false;
    currentKey = key;
    if (ok && ok.rejected && connector.status().loginId === ok.id && connector.status().state === 'tripped') return false;
    const creds = ok ? new ProxyCredentials({ domain: ok.domain, user: ok.user, ntHash: ok.ntHash }, 'auto') : null;
    return connector.useLogin(creds, { id: ok ? ok.id : null, rejected: !!(ok && ok.rejected) });
  };
  const stopWatch = watchLogin(() => { if (isSwappable(usable)) reloadLogin(); });
  const sup = superviseProxy(server, port, { log });
  const extras = [];
  let boundFixed = fixedPort;
  async function listenAlso(nextPort) {
    const side = net.createServer((socket) => server.emit('connection', socket));
    side.maxConnections = server.maxConnections;
    try { await listenOn(side, nextPort); } catch (err) { throw fixedPortError(nextPort, err); }
    if (unref) side.unref();
    server.addSelfPort(nextPort);
    // Why: Earlier ports stay open: running children were given that address when they started.
    extras.push({ side, sup: superviseProxy(side, nextPort, { log }) });
    url = `http://127.0.0.1:${nextPort}`;
    boundFixed = nextPort; fixedPortShared = false;
    Object.assign(env, egressChildEnv(url, directOf(usable), { corporate: !!connector }));
    for (const k of scrubbedKeys) env[k] = url;
    return url;
  }

  function swapUpstream(np) {
    const saved = login();
    const viaLogin = !!autoStart && !!np && np.enabled !== true && np.enabled !== false;
    const next = !sidecar && np && (np.enabled === true || viaLogin)
      ? resolveUpstream({ env: sourceEnv, settings: viaLogin ? viaEnvUrl(np) : np, login: saved && !saved.error ? saved : null, anyScheme: viaLogin }) : null;
    if (next && next.error) { upstreamError = next.error; return { changed: false, upstreamError }; }
    const nextConn = next ? makeConnector(next) : null;
    server.useConnector(nextConn, limitsOf(next));
    connector = nextConn;
    usable = next;
    currentKey = keyOf(usable && usable.login ? { id: usable.login.id, rejected: usable.login.rejected } : null);
    Object.assign(env, egressChildEnv(url, directOf(usable), { corporate: !!connector }));
    if (!connector) delete env[CORPORATE_PROXY_VAR];
    for (const k of Object.keys(env)) {
      if (connector && !PROXY_NAMES.includes(k) && loginFor(env[k], usable)) { env[k] = url; if (!scrubbedKeys.includes(k)) scrubbedKeys.push(k); }
    }
    upstreamError = undefined;
    return { changed: true };
  }

  return {
    status: 'on', policy, replacedProxy, sourceEnv, scrubbedKeys, boundAddress: server.address().address, autoStarted: autoStart && !!connector,
    ...(allowMode ? { setExtraAllow } : {}),
    get url() { return url; },
    get fixedPort() { return boundFixed || undefined; },
    get fixedPortShared() { return boundFixed ? fixedPortShared : undefined; },
    listenAlso,
    get upstreamError() { return upstreamError; },
    get connector() { return connector; },
    get reloadLogin() { return connector ? reloadLogin : undefined; },
    get upstream() { return connector ? { ...connector.status(), warnings: usable.warnings } : undefined; },
    swapUpstream,
    close: async () => {
      stopWatch(); await sup.stop();
      for (const x of extras) { await x.sup.stop(); x.side.close(); }
      connector?.close();
    },
  };
}

const stableJson = (v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`
  : Array.isArray(v) ? `[${v.map(stableJson).join(',')}]` : JSON.stringify(v));
export const liveKeyOf = (np) => { const { fixedPort: _p, ...rest } = np && typeof np === 'object' ? np : {}; return stableJson(rest); };
export const viaEnvUrl = (np) => { const { upstream: _u, ...rest } = np && typeof np === 'object' ? np : {}; return rest; };
const networkProxyOf = (s) => (s && typeof s === 'object' && s.networkProxy && typeof s.networkProxy === 'object' ? s.networkProxy : {});
// Why: Unset must stay unset: false would stop a proxy that runs for the login in HTTP(S)_PROXY.
const wantedOf = (s) => {
  const np = networkProxyOf(s);
  return { ...np, enabled: typeof np.enabled === 'boolean' || networkProxyEnabled(s) ? networkProxyEnabled(s) : undefined };
};

export async function startLiveEgress({ settings = readSettings, readStrict = readSettingsStrict,
  watch = (fn, o) => watchSettingsFile(fn, o), pollMs = 1000, onEnvChange = () => {}, vaultSettled = false, ...startOpts } = {}) {
  let result = await startEgressPolicy({ ...startOpts, settings, vaultSettled });
  let appliedKey = liveKeyOf(wantedOf(settings()));
  let boundFixed = result.status === 'on' ? (result.fixedPort || 0) : null;
  let tail = Promise.resolve();

  async function applyNow(np) {
    const fixed = fixedPortOf(np);
    const pending = []; let portError; let switched = false;
    if (boundFixed !== null && fixed !== boundFixed && result.status === 'on') {
      if (!fixed) boundFixed = 0;
      else {
        try { await result.listenAlso(fixed); boundFixed = fixed; switched = true; }
        catch (err) { portError = `saved, but ${err && err.message ? err.message : err}`; }
      }
    }
    if (switched) { try { onEnvChange(); } catch {} }
    const extra = { ...(portError ? { upstreamError: portError } : {}), ...(switched ? { portSwitched: fixed } : {}) };
    const key = liveKeyOf(np);
    if (key === appliedKey) return { changed: switched, pending, ...extra };
    if (result.status === 'inherited') { appliedKey = key; return { changed: false, pending }; }
    if (result.status === 'on') {
      const r = result.swapUpstream(np);
      if (!r.changed) return { ...r, pending, ...extra };
      appliedKey = key;
      try { onEnvChange(); } catch {}
      return { ...r, pending, ...extra };
    }
    const autoNow = !!np && np.enabled !== true && np.enabled !== false && proxyUrlHasLogin(startOpts.env || process.env);
    if (!(np && (np.enabled === true || autoNow))) { appliedKey = key; return { changed: false, pending: [] }; }
    const next = await startEgressPolicy({ ...startOpts, settings: () => ({ networkProxy: np }), proxyOn: () => !autoNow });
    appliedKey = key;
    if (next.status !== 'on') { result = next; return { changed: false, pending: [], upstreamError: next.upstreamError }; }
    result = next;
    boundFixed = next.fixedPort || 0;
    try { onEnvChange(); } catch {}
    return { changed: true, pending: [] };
  }
  function apply(np) {
    const run = tail.then(() => applyNow(np));
    // Why: Without the catch one failed apply would make every later one fail too.
    tail = run.catch(() => {});
    return run;
  }
  const logApplyError = (err) => startOpts.log?.(`network proxy: the new settings could not be applied (${err && err.message ? err.message : err})`);
  const stopWatch = watch(() => {
    const s = readStrict();
    if (!s) return;
    result.setExtraAllow?.(copilotTenantAllow(s));
    apply(wantedOf(s)).catch(logApplyError);
  }, { intervalMs: pollMs });
  return {
    current: () => result,
    apply,
    close: async () => { stopWatch(); await tail; await result.close(); },
  };
}

export function superviseProxy(server, port, { log = () => {}, host = '127.0.0.1', baseDelayMs = 1000, maxDelayMs = 30_000 } = {}) {
  let stopping = false;
  let delay = baseDelayMs;
  let timer = null;
  let restarts = 0;
  const say = (l) => { try { log(l); } catch {} };
  const schedule = () => {
    if (stopping || timer || server.listening) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopping || server.listening) return;
      server.listen(port, host, () => { restarts += 1; delay = baseDelayMs; say(`policy proxy listening again on ${host}:${port}`); });
    }, delay);
    timer.unref?.();
    delay = Math.min(delay * 2, maxDelayMs);
  };
  server.on('error', (err) => {
    say(`policy proxy error: ${err && err.message ? err.message : err}${server.listening ? '' : '; restarting'}`);
    schedule();
  });
  server.on('close', () => { if (!stopping) { say('policy proxy stopped; restarting'); schedule(); } });
  return {
    restarts: () => restarts,
    stop: () => {
      stopping = true;
      if (timer) { clearTimeout(timer); timer = null; }
      return new Promise((r) => { if (!server.listening) { r(); return; } server.close(() => r()); });
    },
  };
}

const STARTED_FOR_LOGIN = 'started because HTTP(S)_PROXY carries a login, so no child gets the password (networkProxy.enabled: false turns it off)';

function corporateLine(up, url, result = {}) {
  const via = `Corporate proxy: via ${up.upstream} (${AUTH_LABELS[up.auth]})`;
  if (up.state === 'tripped') {
    return `${via}: proxy needs login. The corporate proxy rejected the saved login${up.login ? ` for ${up.login}` : ''}, so Worca sends no credentials; run \`worca proxy login\` or use Settings › Network proxy`;
  }
  const shared = result.fixedPortShared ? `; 127.0.0.1:${result.fixedPort} is served by another Worca, so this one uses ${url}` : '';
  return `${via}${up.login ? `, logged in as ${up.login}` : ''}, local proxy ${url}; NO_PROXY hosts and loopback go direct${shared}`;
}

export function egressNotice(result) {
  if (!result) return null;
  if (result.status === 'off') {
    const withheld = result.loginWithheld ? 'HTTP(S)_PROXY carries a login, so agents, scripts and plugin connectors get no proxy and go direct' : '';
    if (result.upstreamError) return { level: 'warn', text: `Corporate proxy: ${result.upstreamError}; it is not used${withheld ? `, and ${withheld}` : ''}` };
    return withheld ? { level: 'warn', text: `Corporate proxy: turned off (networkProxy.enabled is false), and ${withheld}; turn on Use a corporate proxy (Settings › Network proxy) to keep the login in Worca` } : null;
  }
  const p = result.policy;
  const up = result.upstream;
  const warnings = up ? up.warnings : [];
  if (!p.enforced) {
    const text = result.status === 'inherited'
      ? `Corporate proxy: outbound connections go through the parent Worca's proxy at ${result.url}`
      : [corporateLine(up, result.url, result), ...(result.autoStarted ? [STARTED_FOR_LOGIN] : []), ...warnings].join('; ');
    return { level: warnings.length || up?.state === 'tripped' || result.fixedPortShared ? 'warn' : 'info', text };
  }
  const n = (k, list) => `${k} ${list.length} host${list.length === 1 ? '' : 's'}`;
  const deny = p.deny.filter((h) => h !== '.invalid');
  const lists = p.mode === 'allow' ? `${n('allow', p.allow)}, ${n('deny', deny)}` : n('deny', deny);
  const parts = [`outbound network policy: ${p.mode} (${lists})`];
  if (p.invalidMode) parts.push(`WORCA_EGRESS_MODE=${JSON.stringify(p.invalidMode)} is not open, block or allow, so allow applies`);
  if (result.status === 'inherited') parts.push('enforced by the parent worca\'s proxy');
  else parts.push(`enforced through the proxy at ${result.url} for every child process`);
  if (up) parts.push(`then forwarded to the corporate proxy ${up.upstream} (${AUTH_LABELS[up.auth]})`, ...(up.state === 'tripped' ? ['proxy needs login: run `worca proxy login`'] : []), ...warnings);
  if (result.upstreamError) parts.push(`Corporate proxy: ${result.upstreamError}; it is not used`);
  if (result.replacedProxy) parts.push('the HTTP(S)_PROXY that was set is replaced');
  const warn = p.invalidMode || result.replacedProxy || warnings.length || result.upstreamError || up?.state === 'tripped';
  return { level: warn ? 'warn' : 'info', text: parts.join('; ') };
}
