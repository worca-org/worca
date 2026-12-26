import { networkProxySettings, setNetworkProxy, previewNetworkProxy, networkProxyEnabled, readSettings } from './settings.mjs';
import { proxyState, readProxyLogin, markLoginRejected, upstreamEnv, assertProxyLoginInput, savedLoginRefusal, ProxyLoginError,
  saveProxyLogin, clearProxyLogin, parseAccount, storedRef } from './proxy-credentials.mjs';
import { sidecarConfigured, sidecarClient } from './egress-sidecar-client.mjs';
import { createSidecarProxyHost } from './proxy-host-sidecar.mjs';
import { ntHash } from './ntlm.mjs';
import { viaEnvUrl } from './egress-policy.mjs';
import { checkUpstream, resolveUpstream, upstreamKey, upstreamLabel, fixedPortOf, localProxyUrl } from './upstream-proxy.mjs';

export const PROXY_AGENT_TEXT = 'The corporate proxy login cannot be changed or tested from inside the container while agent isolation is on. Open Worca through its published address.';
export const TESTED_TTL_MS = 10 * 60_000;
export { FIXED_PORT_NOTE } from '../shared/network-proxy-text.mjs';
import { FIXED_PORT_NOTE } from '../shared/network-proxy-text.mjs';
export const UNTESTED_TEXT = 'Test these proxy settings first: Worca switches to a new proxy only after it passed a test';

export function createProxyHost({ egress, apply = () => null, io = {} } = {}) {
  const settings = io.settings ?? networkProxySettings;
  const preview = io.preview ?? previewNetworkProxy;
  const enabledNow = io.enabled ?? (() => networkProxyEnabled(readSettings()));
  const now = io.now ?? Date.now;
  const saveNetworkProxy = io.saveNetworkProxy ?? setNetworkProxy;
  const readLogin = io.readLogin ?? readProxyLogin;
  const markRejected = io.markLoginRejected ?? markLoginRejected;
  const check = io.checkUpstream ?? checkUpstream;
  const envOf = io.env ?? (() => process.env);
  let testRunning = false;
  const passed = new Map();

  const E = () => egress() || null;
  // Why: The local proxy overwrites HTTPS_PROXY, so the settings must read it as it was before.
  const sourceEnv = () => upstreamEnv(E() && E().sourceEnv ? E().sourceEnv : envOf());
  const live = () => (E() && E().connector ? E().connector.status() : null);

  const resolveFor = (np, typed = null) => {
    const login = typed || readLogin();
    return resolveUpstream({ env: sourceEnv(), settings: np, login: login && !login.error ? login : null });
  };
  const passKey = (up) => (up && !up.error ? `${upstreamKey(up)}|${up.login ? up.login.label : ''}` : '');
  const runningKey = () => {
    const l = live();
    if (!l) return '';
    const up = resolveFor(settings());
    return up && !up.error && upstreamLabel(up.host, up.port) === l.upstream ? passKey(up) : '';
  };
  function untested(np, typed = null) {
    if (!(np && np.enabled === true)) return false;
    const up = resolveFor(np, typed);
    if (!up || up.error) return false;
    const key = passKey(up);
    if (key === runningKey()) return false;
    for (const [k, at] of passed) if (now() - at > TESTED_TTL_MS) passed.delete(k);
    return !passed.has(key);
  }

  function status() {
    const eg = E();
    const fixed = fixedPortOf(settings());
    const localUrl = eg ? (eg.status === 'on' ? eg.url : null) : (fixed ? localProxyUrl(fixed) : null);
    const localError = eg && eg.status === 'off' && eg.upstreamError ? eg.upstreamError : null;
    const auto = !enabledNow() && !!(eg && eg.autoStarted && eg.connector);
    return { ...proxyState({ env: sourceEnv(), networkProxy: auto ? viaEnvUrl(settings()) : settings(), login: readLogin(), live: live(),
      enabled: auto || enabledNow(), expectRunning: false, localUrl }),
      localError, settings: settings(), ...((io.loginInVault ?? (() => !!storedRef()))() ? { loginInVault: true } : {}) };
  }

  function chatStatus() {
    const p = status();
    const l = live();
    const login = p.login;
    return {
      enabled: enabledNow(),
      state: p.state, line: p.line, error: p.error || null,
      upstream: p.upstream ? { hostPort: p.upstream, source: p.source, auth: p.auth, authLabel: p.authLabel } : null,
      settings: p.settings,
      local: { url: p.localUrl, running: p.running, error: p.localError },
      login: {
        present: !!login, account: login ? login.label : null, savedAt: login ? login.savedAt : null,
        rejected: !!(login && login.rejected), tripped: l ? l.state === 'tripped' : !!(login && login.rejected),
        error: p.loginError || null,
      },
      connector: l ? { upstream: l.upstream, auth: l.auth, source: l.source, account: l.login || null, state: l.state } : null,
      warnings: p.warnings || [],
    };
  }

  const refuse = (code, error) => ({ status: 409, body: { error, code } });

  function typedRecord(login) {
    const account = assertProxyLoginInput(login && typeof login === 'object' ? login : {});
    return { id: '', ...account, ntHash: ntHash(login.password), savedAt: '', rejected: null };
  }

  async function test(candidate, { record = false, login } = {}) {
    if (testRunning) return refuse('TEST_RUNNING', 'a proxy test is already running');
    let np;
    try { np = candidate === undefined ? settings() : preview(candidate); } catch (err) { return { status: 400, body: { error: err.message, field: 'networkProxy' } }; }
    let typed = null;
    if (login !== undefined) {
      if (!record) return { status: 400, body: { error: 'this test uses the saved login only', field: 'login' } };
      const refusal = savedLoginRefusal(np && np.auth);
      if (refusal) return { status: 400, body: { error: refusal, field: 'login', code: 'BASIC_NO_SAVED_LOGIN' } };
      try { typed = typedRecord(login); } catch (err) {
        if (!(err instanceof ProxyLoginError)) throw err;
        return { status: 400, body: { error: err.message, field: `login.${err.field}` } };
      }
    }
    const up = resolveFor(np, typed);
    if (!up) return refuse('NOT_CONFIGURED', 'no corporate proxy is set up: enter its host and port, then Test');
    if (up.error) return refuse('UPSTREAM_INVALID', up.error);
    testRunning = true;
    try {
      const r = await check(up, {
        startTripped: !!(up.login && up.login.rejected),
        onTrip: ({ upstream, loginId }) => { if (loginId) markRejected(loginId, { upstream }); },
      });
      if (!r.ok) passed.delete(passKey(up));
      else if (record) passed.set(passKey(up), now());
      E()?.reloadLogin?.();
      return { status: 200, body: { ok: r.ok, upstream: r.upstream.upstream, results: r.results } };
    } finally {
      testRunning = false;
    }
  }

  function checkSave(patch, { login } = {}) {
    const next = preview(patch ?? null);
    let typed = null;
    if (login !== undefined) { try { typed = typedRecord(login); } catch (err) { if (!(err instanceof ProxyLoginError)) throw err; } }
    return { next, refused: untested(next, typed) ? refuse('UNTESTED', UNTESTED_TEXT) : null };
  }

  async function applyWritten(networkProxy, beforeFixed) {
    const fallback = { changed: false, pending: fixedPortOf(networkProxy) !== beforeFixed ? ['fixedPort'] : [] };
    let out;
    try { out = (await apply(networkProxy)) || fallback; }
    catch (err) { out = { ...fallback, upstreamError: `saved, but not applied yet: ${err && err.message ? err.message : err}` }; }
    const pending = out.pending || [];
    return { networkProxy, applied: !!out.changed, restartNeeded: pending.length > 0, pending,
      notes: pending.includes('fixedPort') ? { fixedPort: FIXED_PORT_NOTE } : {},
      ...(out.upstreamError ? { upstreamError: out.upstreamError } : {}) };
  }

  async function saveSettings(patch) {
    const { refused } = checkSave(patch);
    if (refused) return { refused };
    const beforeFixed = fixedPortOf(settings());
    return applyWritten(await saveNetworkProxy(patch ?? null), beforeFixed);
  }

  const vaultRefusal = (err) => (err?.name === 'SettingsVaultError'
    ? { status: err.code === 'VAULT_REF_REFUSED' ? 400 : 503, body: { error: err.message, code: err.code } } : null);
  async function login(body = {}) {
    const refusal = savedLoginRefusal(settings().auth);
    if (refusal) return { status: 409, body: { error: refusal, field: 'auth', code: 'BASIC_NO_SAVED_LOGIN' } };
    const account = body.domain ? { domain: body.domain, user: body.user } : parseAccount(body.user);
    try {
      await (io.saveLogin ?? saveProxyLogin)({ ...account, password: typeof body.password === 'string' ? body.password : '' });
    } catch (err) {
      if (err instanceof ProxyLoginError) return { status: 400, body: { error: err.message, field: err.field } };
      const v = vaultRefusal(err);
      if (v) return v;
      return { status: 500, body: { error: `the login could not be saved (${err && typeof err.code === 'string' ? err.code : 'error'})` } };
    }
    E()?.reloadLogin?.();
    return { status: 200, body: status() };
  }
  async function logout() {
    try {
      await (io.clearLogin ?? clearProxyLogin)();
    } catch (err) {
      const v = vaultRefusal(err);
      if (v) return v;
      return { status: 500, body: { error: `the login could not be deleted (${err && typeof err.code === 'string' ? err.code : 'error'})` } };
    }
    E()?.reloadLogin?.();
    return { status: 200, body: status() };
  }

  const native = { status, chatStatus, test, saveSettings, checkSave, applyWritten, login, logout, fixedPortNow: () => fixedPortOf(settings()) };
  let side = null;
  const sidecarHost = () => {
    if (io.sidecar !== undefined) return io.sidecar;
    if (!sidecarConfigured(envOf())) return null;
    return (side ||= createSidecarProxyHost({ client: sidecarClient(), now }));
  };
  const via = (name) => (...args) => { const h = sidecarHost(); return h ? h[name](...args) : native[name](...args); };
  return {
    status: via('status'), chatStatus: via('chatStatus'), test: via('test'), saveSettings: via('saveSettings'),
    checkSave: via('checkSave'), applyWritten: via('applyWritten'), login: via('login'), logout: via('logout'), fixedPortNow: via('fixedPortNow'),
    sidecar: () => sidecarHost(),
  };
}
