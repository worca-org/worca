import { assertNetworkProxyInput, mergeNetworkProxy } from './settings.mjs';
import { parseUpstreamUrl, upstreamLabel } from './upstream-proxy.mjs';
import { STATE_TEXT } from './proxy-credentials.mjs';
import { SidecarError } from './egress-sidecar-client.mjs';

export const SIDECAR_LOCAL_URL = 'http://egress:3128';
export const MANAGED_NOTE = 'The corporate proxy login on this instance is managed by the operator. Worca shows its status only.';
const TTL_MS = 10 * 60_000;
const SIDECAR_KEYS = ['enabled', 'upstream', 'auth', 'noProxy', 'timeouts'];
const UNTESTED = 'Test these proxy settings first: Worca switches to a new proxy only after it passed a test';

export function sidecarPatch(patch) {
  if (patch === null || patch === '') return null;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const { fixedPort: _f, ...rest } = patch;
  return rest;
}

export function sidecarView(b) {
  const s = { ...(b && b.settings && typeof b.settings === 'object' ? b.settings : {}) };
  if (!s.upstream && b.upstream) s.upstream = `http://${b.upstream}`;
  s.enabled = s.enabled !== false && !!b.upstream;
  const rejected = b.managed && b.state === 'needs-login';
  const line = rejected ? managedRejectedLine(b.login) : b.line;
  const lineTitle = rejected ? [b.login?.label, b.upstream, b.login?.rejected?.at ? `rejected ${b.login.rejected.at}` : '', 'WORCA_EGRESS_LOGIN_FILE'].filter(Boolean).join(' · ') : undefined;
  return { ...b, ...(line !== undefined ? { line } : {}), ...(lineTitle ? { lineTitle } : {}), settings: s, localUrl: SIDECAR_LOCAL_URL, localError: b.upstreamError || null, sidecar: true, managed: !!b.managed,
    ...(b.managed ? { managedNote: MANAGED_NOTE } : {}) };
}

export const unreachableLine = () => 'No answer · Worca cannot read or change the proxy settings or the login until the egress sidecar answers. Check that it runs, then Retry.';
export const managedRejectedLine = (login) => `Needs login · The proxy rejected the login${login?.label ? ` of ${login.label}` : ''}. The operator must replace the login file; nobody can log in again from Worca.`;

function unreachable(err) {
  const st = { state: 'error', text: STATE_TEXT.error, error: err.message, login: null, loginError: null, running: false,
    restartNeeded: false, warnings: [], settings: {}, localUrl: SIDECAR_LOCAL_URL, localError: err.message, sidecar: true, managed: false, unreachable: true };
  return { ...st, line: unreachableLine(), lineTitle: err.message };
}

const hostPortOf = (up) => { if (!up) return null; const p = parseUpstreamUrl(up); return p.error ? null : upstreamLabel(p.host, p.port); };

export function createSidecarProxyHost({ client, now = Date.now }) {
  const passed = new Map();
  const call = async (fn) => {
    try { return await fn(); } catch (err) {
      if (err instanceof SidecarError) return { status: 502, body: { error: err.message, code: err.code } };
      throw err;
    }
  };
  async function raw() {
    const r = await call(() => client.status());
    if (r.status !== 200 || !r.body) throw new SidecarError(r.body && r.body.error ? r.body.error : `the egress sidecar answered ${r.status}`);
    return r.body;
  }
  async function status() {
    try { return sidecarView(await raw()); } catch (err) { if (err instanceof SidecarError) return unreachable(err); throw err; }
  }
  const keyOf = (np, fallback) => `${hostPortOf(np.upstream) || fallback || ''}|${np.auth || 'auto'}`;
  function untested(cur, next) {
    if (!next || next.enabled === false) return false;
    if (keyOf(next, cur.upstream) === keyOf(cur.settings || {}, cur.upstream)) return false;
    for (const [k, at] of passed) if (now() - at > TTL_MS) passed.delete(k);
    return !passed.has(keyOf(next, cur.upstream));
  }
  const refuse = (status, body) => ({ status, body });

  return {
    sidecar: true,
    status,
    async chatStatus() {
      const p = await status();
      const login = p.login;
      const l = p.running ? { state: p.state === 'needs-login' ? 'tripped' : p.state } : null;
      return {
        enabled: !!p.settings.enabled, state: p.state, line: p.line, error: p.error || null,
        upstream: p.upstream ? { hostPort: p.upstream, source: 'sidecar', auth: p.auth, authLabel: p.authLabel } : null,
        settings: p.settings, local: { url: p.localUrl, running: !!p.running, error: p.localError },
        login: { present: !!login, account: login ? login.label : null, savedAt: login ? login.savedAt : null,
          rejected: !!(login && login.rejected), tripped: p.state === 'needs-login', error: p.loginError || null },
        connector: l && p.upstream ? { upstream: p.upstream, auth: p.auth, source: 'sidecar', account: login ? login.label : null, state: l.state } : null,
        warnings: p.warnings || [], sidecar: true, managed: !!p.managed,
      };
    },
    async test(candidate, { record = false, login } = {}) {
      if (login !== undefined && !record) return refuse(400, { error: 'this test uses the saved login only', field: 'login' });
      const body = {};
      if (candidate !== undefined) {
        try { assertNetworkProxyInput(candidate); } catch (err) { return refuse(400, { error: err.message, field: 'networkProxy' }); }
        body.networkProxy = sidecarPatch(candidate);
      }
      if (login !== undefined) body.login = login;
      const r = await call(() => client.test(body));
      if (r.status === 200 && r.body && r.body.ok && record) {
        try {
          const cur = await raw();
          const next = candidate === undefined ? (cur.settings || {}) : mergeNetworkProxy(cur.settings || {}, sidecarPatch(candidate) || {});
          passed.set(keyOf(next, cur.upstream), now());
        } catch {}
      }
      return { status: r.status, body: r.body || {} };
    },
    async checkSave(patch) {
      assertNetworkProxyInput(patch ?? null);
      const cur = await raw();
      const next = mergeNetworkProxy(cur.settings || {}, sidecarPatch(patch ?? null) || {});
      if (cur.managed) return { next, refused: refuse(409, { error: MANAGED_NOTE, code: 'MANAGED' }) };
      return { next, refused: untested(cur, next) ? refuse(409, { error: UNTESTED, code: 'UNTESTED' }) : null };
    },
    async applyWritten(networkProxy) {
      const patch = Object.fromEntries(SIDECAR_KEYS.map((k) => [k, networkProxy && networkProxy[k] !== undefined ? networkProxy[k] : null]));
      const r = await call(() => client.saveSettings({ networkProxy: patch }));
      const base = { networkProxy, restartNeeded: false, pending: [], notes: {} };
      if (r.status !== 200) return { ...base, applied: false, upstreamError: `the egress sidecar did not take the proxy settings: ${r.body && r.body.error ? r.body.error : r.status}` };
      return { ...base, applied: true, ...(r.body.loginDropped ? { loginDropped: true } : {}) };
    },
    async saveSettings(patch) {
      assertNetworkProxyInput(patch ?? null);
      let cur;
      try { cur = await raw(); } catch (err) { if (err instanceof SidecarError) return { refused: refuse(502, { error: err.message, code: 'SIDECAR_UNREACHABLE' }) }; throw err; }
      if (cur.managed) return { refused: refuse(409, { error: MANAGED_NOTE, code: 'MANAGED' }) };
      const next = mergeNetworkProxy(cur.settings || {}, sidecarPatch(patch ?? null) || {});
      if (patch !== null && patch !== '' && untested(cur, next)) return { refused: refuse(409, { error: UNTESTED, code: 'UNTESTED' }) };
      const r = await call(() => client.saveSettings({ networkProxy: sidecarPatch(patch ?? null) }));
      if (r.status !== 200) return { refused: refuse(r.status === 400 ? 400 : r.status, r.body || { error: `the egress sidecar answered ${r.status}` }) };
      return { networkProxy: r.body.networkProxy, applied: true, restartNeeded: false, pending: [], notes: {},
        ...(r.body.loginDropped ? { loginDropped: true } : {}) };
    },
    async login({ domain = '', user, password } = {}) {
      const r = await call(() => client.login({ ...(domain ? { domain } : {}), user, password }));
      return r.status === 200 ? { status: 200, body: sidecarView(r.body) } : { status: r.status, body: r.body || {} };
    },
    async logout() {
      const r = await call(() => client.logout());
      return r.status === 200 ? { status: 200, body: sidecarView(r.body) } : { status: r.status, body: r.body || {} };
    },
    async detect() {
      const p = await status();
      if (!p.upstream) return { found: false, source: 'sidecar', line: p.state === 'error' ? p.line : 'The egress sidecar has no corporate proxy yet: enter its host and port.' };
      const i = p.upstream.lastIndexOf(':');
      const noProxy = Array.isArray(p.settings.noProxy) ? p.settings.noProxy : String(p.settings.noProxy || '').split(',').map((x) => x.trim()).filter(Boolean);
      return { found: true, source: 'sidecar', host: p.upstream.slice(0, i).replace(/^\[|\]$/g, ''), port: Number(p.upstream.slice(i + 1)), noProxy, also: [],
        line: `From the egress sidecar, which logs in to ${p.upstream}.` };
    },
    fixedPortNow: () => 0,
  };
}
