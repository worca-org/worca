import { BUILD_BASE_URL } from './build-flags.mjs';

export const DEFAULT_BASE_URL = BUILD_BASE_URL || 'http://127.0.0.1:4317';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export class WorcaError extends Error {
  constructor(kind, message, { status = 0, code = null } = {}) { super(message); this.kind = kind; this.status = status; this.code = code; }
}

export function normalizeBaseUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? '').trim()); } catch { return null; }
  if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) return null;
  return `${u.protocol}//${u.host}`;
}

export function selfOriginOf(runtime) {
  try { const u = runtime && typeof runtime.getURL === 'function' ? String(runtime.getURL('')) : ''; return u ? u.replace(/\/$/, '') : null; } catch { return null; }
}

export function createWorcaClient({ fetch: f, getConfig, selfOrigin = null }) {
  async function call(path, { method = 'GET', body, auth = true, signal, raw = false, headers: extra = {} } = {}) {
    const { baseUrl: rawBase, token } = await getConfig();
    // Why: Checked again at the last moment: a bad address in storage must never get the token.
    const baseUrl = normalizeBaseUrl(rawBase);
    if (!baseUrl) throw new WorcaError('offline', 'The Worca address must be http on 127.0.0.1, localhost or [::1]');
    const headers = { ...extra };
    if (selfOrigin) headers['X-Worca-Extension'] = selfOrigin;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await f(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal, credentials: 'omit', cache: 'no-store' });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      throw new WorcaError('offline', `Worca is not running at ${baseUrl}`);
    }
    if (raw) return res;
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
      const code = (data && data.code) || null;
      const kind = code === 'extension-unpaired' ? 'unpaired' : code === 'extension-remote-mode' ? 'remote' : 'http';
      throw new WorcaError(kind, (data && data.error) || `request failed (${res.status})`, { status: res.status, code });
    }
    return data;
  }
  async function wsUrl() {
    const baseUrl = normalizeBaseUrl((await getConfig()).baseUrl);
    if (!baseUrl) throw new WorcaError('offline', 'The Worca address must be http on 127.0.0.1, localhost or [::1]');
    return `${baseUrl.replace(/^http/, 'ws')}/ws`;
  }
  return { call, wsUrl };
}
