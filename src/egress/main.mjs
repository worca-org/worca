import { mkdirSync, readFileSync } from 'node:fs';
import process from 'node:process';
import { createProxy, readEgressPolicy, parseAllow } from '../core/egress-proxy.mjs';
import { createUpstreamConnector, resolveUpstream, ProxyError } from '../core/upstream-proxy.mjs';
import { watchProxyLogin, redactProxyLine } from '../core/proxy-credentials.mjs';
import { readSecretVar } from '../core/secret-env.mjs';
import { MIN_SECRET, EGRESS_SECRET_VAR } from '../core/egress-sidecar-client.mjs';
import { createSettingsSource, createLoginSource } from './store.mjs';
import { createSidecarApi } from './api.mjs';

const EX_CONFIG = 78;
export const SIDECAR_API_VERSION = 1;

const parsePort = (v, d) => {
  if (v === undefined || String(v).trim() === '') return d;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n < 65536 ? n : NaN;
};

export function readSidecarConfig(env = process.env, readFile = readFileSync) {
  const errors = [];
  const port = parsePort(env.WORCA_EGRESS_PORT, 3128);
  const apiPort = parsePort(env.WORCA_EGRESS_API_PORT, 3129);
  if (Number.isNaN(port)) errors.push('WORCA_EGRESS_PORT must be a port number');
  if (Number.isNaN(apiPort)) errors.push('WORCA_EGRESS_API_PORT must be a port number');
  if (port === apiPort && port !== 0) errors.push('WORCA_EGRESS_PORT and WORCA_EGRESS_API_PORT must differ');
  const secret = readSecretVar(env, EGRESS_SECRET_VAR, readFile);
  if (secret.error) errors.push(secret.error);
  else if (secret.value && secret.value.length < MIN_SECRET) errors.push(`${EGRESS_SECRET_VAR} is too short: use at least ${MIN_SECRET} characters (\`worca broker secrets\` prints one)`);
  const dataDir = String(env.WORCA_EGRESS_DATA_DIR || '').trim() || null;
  const loginFile = String(env.WORCA_EGRESS_LOGIN_FILE || '').trim() || null;
  if (!dataDir && !loginFile) errors.push('WORCA_EGRESS_DATA_DIR is required: the folder on the sidecar\'s own volume that holds the login');
  const modeSet = String(env.WORCA_EGRESS_MODE ?? '').trim() !== '';
  const policy = modeSet ? { policy: readEgressPolicy(env) }
    : String(env.WORCA_EGRESS_ALLOWLIST || '').trim() === '1' ? { allow: parseAllow(env.WORCA_EGRESS_ALLOW) }
      : { policy: { mode: 'open', enforced: false, allow: [], deny: [] } };
  return { config: { port, apiPort, host: String(env.WORCA_EGRESS_HOST || '0.0.0.0').trim(), secret: secret.value, dataDir, loginFile, ...policy }, errors };
}

const listen = (server, port, host) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, host, () => { server.off('error', reject); resolve(server.address().port); });
});

const refuseAll = (why) => ({ route: () => 'upstream', tunnel: async () => { throw new ProxyError(502, why); }, close: () => {},
  forward: (_req, res) => res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }).end(`Worca: ${why}\n`) });

export async function startEgressSidecar({ config, env = process.env, log = (l) => process.stdout.write(`${l}\n`), pollMs = 1000, now = Date.now }) {
  const dataDir = config.dataDir;
  if (dataDir) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const managed = !!config.loginFile;
  const say = (l) => { try { log(l); } catch {} };
  // Why: A settings file left on the volume would send the operator's login to the proxy it names.
  const settings = createSettingsSource({ dataDir: managed ? null : dataDir, waitMs: pollMs });
  const logins = createLoginSource({ dataDir, env, settings, loginFile: config.loginFile, now, onDrop: (why) => say(`Corporate proxy: ${why}`) });
  let told = null;
  const tellProblem = () => {
    const problem = settings.problem();
    if (problem && problem !== told) say(`Corporate proxy: ${problem}`);
    told = problem;
  };

  let connector = null;
  let currentKey = null;
  let builtFor = null;
  let upstreamError = null;
  let refused = null;
  let loginUnusable = false;
  let warnings = [];
  const settingsKey = () => JSON.stringify([settings.known() || settings.problem(), settings.current()]);
  const keyOf = (login) => JSON.stringify([settingsKey(), login && !login.error ? [login.id, login.savedAt, login.rejected && login.rejected.at] : login && login.error]);
  const server = createProxy({ ...(config.policy ? { policy: config.policy } : { allow: config.allow }),
    log: (line) => { if (/ DENY /.test(line)) say(line); } });

  function rebuild({ force = false } = {}) {
    const np = settings.current();
    const login = logins.current();
    loginUnusable = !!(login && login.error);
    const key = keyOf(login);
    if (!force && key === currentKey) return false;
    currentKey = key;
    builtFor = settingsKey();
    const up = np.enabled === false ? null : resolveUpstream({ env, settings: np, login: login && !login.error ? login : null, anyScheme: !np.upstream });
    refused = !settings.known() && (!up || up.error) ? `the egress sidecar cannot tell which corporate proxy to use, so it connects to nothing: ${settings.problem()}` : null;
    upstreamError = refused || (up && up.error ? up.error : null);
    warnings = up && !up.error ? up.warnings : [];
    if (loginUnusable) say(`Corporate proxy: the saved login cannot be used (${login.error})`);
    const next = up && !up.error ? createUpstreamConnector(up, {
      log: (l) => say(`Corporate proxy: ${redactProxyLine(l)}`),
      startTripped: !!(up.login && up.login.rejected),
      onTrip: ({ upstream, loginId }) => logins.markRejected(loginId, upstream),
    }) : null;
    server.useConnector(next ?? (refused ? refuseAll(refused) : null), up && !up.error ? { connectTimeoutMs: up.timeouts.connectMs, idleTimeoutMs: up.timeouts.idleMs } : {});
    connector = next;
    const via = connector ? connector.status() : null;
    say(via ? `Corporate proxy: via ${via.upstream}${via.login ? `, logged in as ${via.login}` : ', no login'}${via.state === 'tripped' ? ' (proxy needs login)' : ''}`
      : `Corporate proxy: ${refused || `none${upstreamError ? ` (${upstreamError})` : ''}; connections go direct`}`);
    return true;
  }
  tellProblem();
  rebuild({ force: true });
  const stopWatch = dataDir && !managed ? watchProxyLogin(() => rebuild(), { home: dataDir, intervalMs: pollMs }) : () => {};
  let seen = logins.managedSig();
  const managedSettled = () => { const last = seen; seen = logins.managedSig(); return seen === last; };
  const editTimer = managed || dataDir ? setInterval(() => {
    settings.poll();
    tellProblem();
    // Why: An error thrown in a timer ends the sidecar, and with it every connection out of the box.
    try { if (managed ? managedSettled() : loginUnusable || settingsKey() !== builtFor) rebuild(); } catch {}
  }, pollMs) : null;
  editTimer?.unref();

  const ports = { proxy: await listen(server, config.port, config.host) };
  let api = null;
  if (config.secret) {
    api = createSidecarApi({ secret: config.secret, dataDir, env, managed, settings, logins, rebuild,
      live: () => connector, refused: () => refused, upstreamError: () => upstreamError, warnings: () => [settings.problem(), ...warnings].filter(Boolean),
      policy: () => (config.policy ? { mode: config.policy.mode, allow: config.policy.allow, deny: config.policy.deny } : { mode: 'allowlist', allow: config.allow, deny: [] }) });
    ports.api = await listen(api, config.apiPort, config.host);
  } else {
    say(`${EGRESS_SECRET_VAR} is not set: the internal API is off, so the login can only come from WORCA_EGRESS_LOGIN_FILE or the proxy URL`);
  }
  return {
    ports,
    connector: () => connector,
    rebuild,
    close: async () => {
      stopWatch(); clearInterval(editTimer);
      await new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); });
      if (api) await new Promise((r) => { api.close(() => r()); api.closeAllConnections?.(); });
      connector?.close();
    },
  };
}

const CLIENT_VERBS = new Set(['status', 'login', 'logout', 'test']);

export async function runEgressCli(args = [], { env = process.env, out = (s) => process.stdout.write(`${s}\n`), fail = (s) => process.stderr.write(`worca egress: ${s}\n`) } = {}) {
  const sub = args[0] || 'serve';
  if (CLIENT_VERBS.has(sub)) {
    const { cmdProxy } = await import('../cli/proxy.mjs');
    const port = parsePort(env.WORCA_EGRESS_API_PORT, 3129);
    return cmdProxy([sub, ...args.slice(1)], { out, fail, env: { ...env, WORCA_EGRESS_API_URL: `http://127.0.0.1:${port}` } });
  }
  if (sub !== 'serve') { process.stderr.write('usage: worca egress [serve | status | login | logout | test]\n'); return 2; }
  const { config, errors } = readSidecarConfig(env);
  delete env[EGRESS_SECRET_VAR]; delete env[`${EGRESS_SECRET_VAR}_FILE`];
  if (errors.length) { for (const e of errors) fail(e); return EX_CONFIG; }
  const s = await startEgressSidecar({ config, env });
  const what = config.policy ? `mode = ${config.policy.mode}` : `allow = ${config.allow.join(', ')}`;
  out(`worca egress sidecar (API v${SIDECAR_API_VERSION}) listening: proxy :${s.ports.proxy}${s.ports.api ? `, API :${s.ports.api}` : ''}; ${what}${config.loginFile ? '; login managed by the operator' : ''}`);
  await new Promise((resolve) => { for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { s.close().then(resolve); }); });
  return 0;
}
