import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './json-atomic.mjs';
import { worcaHome } from './projects.mjs';
import { isAzureHost, AZURE_HOST } from '../shared/azure-remote.mjs';
import { BITBUCKET_HOST } from '../shared/bitbucket-remote.mjs';

const MIN_WINDOW_MS = 5_000;
const MAX_WINDOW_MS = 3_600_000;
const FALLBACK_MS = 15 * 60_000;
const SECONDARY_MS = 60_000;
const BITBUCKET_API_HOST = 'api.bitbucket.org';

let _dir = null;
let _suspended = false;
let _now = () => Date.now();
const _probes = new Map();

export function limitsPath() {
  try { return join(_dir || join(worcaHome(), 'pr'), 'host-limits.json'); } catch { return null; }
}

const activePath = () => (_suspended ? null : limitsPath());
const keyOf = (host, resource) => (host && resource ? `${String(host).toLowerCase()}:${resource}` : null);

export const limitTracking = () => activePath() !== null;

export function readLimitKey(host) {
  const h = String(host || '').toLowerCase();
  if (h === BITBUCKET_HOST || h === BITBUCKET_API_HOST) return { host: BITBUCKET_API_HOST, resource: 'api' };
  if (isAzureHost(h)) return { host: AZURE_HOST, resource: 'api' };
  return { host: h || null, resource: 'graphql' };
}

export function readLimitKeyOfPrUrl(prUrl) {
  try { return readLimitKey(new URL(String(prUrl)).hostname); } catch { return null; }
}

function readState(path) {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    return v && typeof v === 'object' && v.v === 1 ? v : { v: 1 };
  } catch { return { v: 1 }; }
}

export function limitBlocked({ host, resource } = {}, { now = _now() } = {}) {
  const key = keyOf(host, resource);
  const path = key ? activePath() : null;
  if (!path) return null;
  const w = readState(path)[key];
  return w && Number.isFinite(w.until) && now < w.until ? { until: w.until } : null;
}

export function parseRetryAfter(value, { now = _now() } = {}) {
  const s = String(value ?? '').trim();
  if (/^\d+$/.test(s)) return now + Number(s) * 1000;
  if (!/^[A-Za-z]{3,},? /.test(s)) return null;
  const at = Date.parse(s);
  return Number.isFinite(at) ? at : null;
}

export function noteLimited({ host, resource } = {}, { retryAfter = null, resetAt = null, fallbackMs = FALLBACK_MS, now = _now(), source = null } = {}) {
  const after = parseRetryAfter(retryAfter, { now });
  const raw = after ?? (Number.isFinite(resetAt) ? resetAt : now + fallbackMs);
  const until = Math.min(Math.max(raw, now + MIN_WINDOW_MS), now + MAX_WINDOW_MS);
  const key = keyOf(host, resource);
  const path = key ? activePath() : null;
  if (!path) return { until };
  try {
    const state = readState(path);
    const prev = state[key];
    if (prev && Number.isFinite(prev.until) && prev.until >= until) return { until: prev.until };
    for (const [k, w] of Object.entries(state)) if (k !== 'v' && !(w?.until > now)) delete state[k];
    state[key] = { until, at: now, source: source || (after != null ? 'retry-after' : Number.isFinite(resetAt) ? 'reset' : 'fallback') };
    writeJsonAtomic(path, state);
  // Why: If this threw, a disk that refuses the write would fail the pull request call that hit the limit.
  } catch {}
  return { until };
}

export function isRateLimitText(text) {
  return /rate.?limit|secondary rate|abuse detection/i.test(String(text || ''));
}

export function probeGhReset({ host, resource }, run) {
  const key = keyOf(host, resource);
  const running = _probes.get(key);
  if (running) return running;
  const probe = (async () => {
    try {
      const p = await run(['api', 'rate_limit', '--hostname', host]);
      const r = p.ok ? JSON.parse(p.stdout).resources?.[resource] : null;
      if (r && r.remaining > 0) return _now() + SECONDARY_MS;
      return r && Number.isFinite(r.reset) ? r.reset * 1000 : null;
    } catch { return null; }
  })().finally(() => _probes.delete(key));
  _probes.set(key, probe);
  return probe;
}

export class RateLimitedError extends Error {
  constructor({ host, resource, retryAt, message = null }) {
    super(message || `${host} rate limit reached: Worca waits until ${new Date(retryAt).toISOString()}`);
    this.name = 'RateLimitedError';
    this.kind = 'rate-limited';
    this.status = 429;
    this.host = host;
    this.resource = resource;
    this.retryAt = retryAt;
  }
}

export const _testing = {
  useDir(dir) { _dir = dir || null; if (dir) _suspended = false; },
  suspend() { _suspended = true; },
  suspendUnlessDir() { if (!_dir) _suspended = true; },
  resume() { _suspended = false; },
  clear() { const path = activePath(); if (path) rmSync(path, { force: true }); },
  reset() { _dir = null; _suspended = false; _now = () => Date.now(); _probes.clear(); },
  setNow(fn) { _now = typeof fn === 'function' ? fn : () => Date.now(); },
};
