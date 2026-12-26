import { readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readSecretVar } from './secret-env.mjs';
import { recordSecretFile } from './secret-files.mjs';

export const BOOT_ID = `srv-${randomUUID()}`;
const INFO_TTL_MS = 60_000;
const CALL_TIMEOUT_MS = 10_000;

export function brokerEnabled(env = process.env) {
  return typeof env.WORCA_BROKER_URL === 'string' && env.WORCA_BROKER_URL.trim() !== '';
}

export function brokerEngineRefusal(engine, env = process.env) {
  if (!brokerEnabled(env) || !engine || engine === 'claude' || engine === 'mock') return null;
  return `the credential broker is on, and ${engine} signs in with its own credentials, which the broker cannot bill or revoke`;
}

export function brokerConfig(env = process.env, readFile = readFileSync) {
  if (!brokerEnabled(env)) return null;
  let url = String(env.WORCA_BROKER_URL).trim().replace(/\/+$/, '');
  let error = null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') error = 'WORCA_BROKER_URL must be http(s)';
    else if (u.pathname !== '/' || u.search || u.username) error = 'WORCA_BROKER_URL must be an origin, e.g. http://broker:8080';
    url = u.origin;
  } catch { error = 'WORCA_BROKER_URL is not a URL'; }
  const secret = readSecretVar(env, 'WORCA_BROKER_SECRET', readFile);
  if (secret.error) error ||= secret.error;
  else if (!secret.value) error ||= 'WORCA_BROKER_SECRET (or WORCA_BROKER_SECRET_FILE) is required with WORCA_BROKER_URL';
  return { url, secret: secret.value, error };
}

let _secret = null;
let _secretFileError = null;
let _secretFileMode = null;

export function sealBrokerSecret({ readFile = readFileSync, stat = statSync } = {}) {
  const file = String(process.env.WORCA_BROKER_SECRET_FILE || '').trim();
  if (file) {
    const read = readSecretVar(process.env, 'WORCA_BROKER_SECRET', readFile);
    _secret = read.value; _secretFileError = read.error; _secretFileMode = null;
    if (_secret) {
      try { _secretFileMode = stat(file).mode & 0o777; } catch { _secretFileMode = null; }
      recordSecretFile('WORCA_BROKER_SECRET_FILE', file, { stat });
    }
    delete process.env.WORCA_BROKER_SECRET_FILE;
    delete process.env.WORCA_BROKER_SECRET;
    _cfg = null;
    return;
  }
  if (typeof process.env.WORCA_BROKER_SECRET !== 'string') return;
  _secret = process.env.WORCA_BROKER_SECRET;
  _secretFileError = null; _secretFileMode = null;
  delete process.env.WORCA_BROKER_SECRET;
}

export function sealedSecretFileMode() { return _secretFileMode; }

let _cfg = null;
export function currentBrokerConfig() {
  if (!_cfg) {
    sealBrokerSecret();
    const env = { ...process.env };
    if (_secret !== null) env.WORCA_BROKER_SECRET = _secret;
    _cfg = brokerConfig(env);
    if (_cfg && _secretFileError) _cfg = { ..._cfg, error: _secretFileError };
  }
  return _cfg;
}
const cfg = currentBrokerConfig;
export function resetBrokerClient() { _cfg = null; _info = null; }

async function call(method, path, body, { timeoutMs = CALL_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const c = cfg();
  if (!c) throw new Error('the credential broker is not configured');
  if (c.error) throw new Error(c.error);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(`${c.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${c.secret}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
  } catch (err) {
    throw new Error(`cannot reach the credential broker at ${c.url}: ${err.name === 'AbortError' ? 'timed out' : (err.cause?.code || err.message)}`);
  } finally { clearTimeout(timer); }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const why = res.status === 401 ? 'the broker refused worca\'s secret (WORCA_BROKER_SECRET differs between worca and the broker)' : (data?.error || `HTTP ${res.status}`);
    throw Object.assign(new Error(`credential broker: ${why}`), { status: res.status });
  }
  return data;
}

let _info = null;
export async function brokerInfo({ force = false } = {}) {
  if (!force && _info && Date.now() - _info.at < INFO_TTL_MS) return _info.value;
  const value = await call('GET', '/internal/info');
  _info = { at: Date.now(), value };
  return value;
}

export function cachedBrokerInfo() { return _info ? _info.value : null; }

export async function mintSpawnToken({ billTo, slots, runId = null, threadId = null, kind = 'phase', ttlSec, budgetUsd, isolated = false } = {}) {
  const spawnId = `sp-${randomUUID()}`;
  const body = { billTo, slots, spawnId, kind, issuer: BOOT_ID, isolated: isolated === true };
  if (runId) body.runId = String(runId);
  if (threadId) body.threadId = String(threadId);
  if (ttlSec) body.ttlSec = ttlSec;
  if (budgetUsd != null) body.budgetUsd = budgetUsd;
  const r = await call('POST', '/internal/tokens', body);
  return { ...r, spawnId };
}

export async function revokeSpawnToken(spawnId) {
  if (!spawnId) return;
  try { await call('DELETE', `/internal/tokens/${encodeURIComponent(spawnId)}`); }
  catch (err) { console.warn(`[worca] broker: could not revoke a spawn token (it expires on its own): ${err.message}`); }
}

export async function revokeStaleTokens() {
  return call('POST', '/internal/tokens/revoke', { exceptIssuer: BOOT_ID });
}

export async function personGithubToken(person) {
  try {
    return await call('POST', '/internal/github-token', { person });
  } catch (err) {
    const m = /not connected|not set up|renew|sign in again/i.exec(err.message || '');
    err.code = !m ? err.code : /not set up/i.test(m[0]) ? 'not_configured' : /not connected/i.test(m[0]) ? 'not_connected' : 'expired';
    throw err;
  }
}

export async function personSlots(person) {
  return call('GET', `/internal/people/${encodeURIComponent(String(person || '').toLowerCase())}/slots`);
}

export async function putPluginSlots(slots) {
  return call('PUT', '/internal/plugin-slots', { slots });
}

export async function brokerUsageSummary({ since, until } = {}) {
  const q = new URLSearchParams();
  if (since) q.set('since', since);
  if (until) q.set('until', until);
  return call('GET', `/internal/usage/summary${q.size ? `?${q}` : ''}`);
}

export function foldUsageByPerson(rows = []) {
  const by = new Map();
  for (const r of rows) {
    const p = by.get(r.billTo) || { person: r.billTo, usd: 0, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, lastAt: null, slots: [] };
    p.usd += Number(r.usd) || 0;
    p.requests += Number(r.requests) || 0;
    p.inputTokens += Number(r.inputTokens) || 0;
    p.outputTokens += Number(r.outputTokens) || 0;
    p.cacheReadTokens += Number(r.cacheReadTokens) || 0;
    if (!p.lastAt || (r.lastAt && r.lastAt > p.lastAt)) p.lastAt = r.lastAt || p.lastAt;
    p.slots.push({ slot: r.slot, plan: r.plan || 'api', usd: Number(r.usd) || 0, requests: Number(r.requests) || 0 });
    by.set(r.billTo, p);
  }
  return [...by.values()].sort((a, b) => b.usd - a.usd || b.requests - a.requests);
}

export function slotBaseUrl(slot, env = process.env) {
  const c = brokerConfig(env);
  return c ? `${c.url}/p/${slot}` : null;
}

export function slotOfBaseUrl(url, env = process.env) {
  const c = brokerConfig(env);
  if (!c || typeof url !== 'string') return null;
  const m = new RegExp(`^${c.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/p/([a-z][a-z0-9-]{1,31})/?$`).exec(url.trim());
  return m ? m[1] : null;
}

export async function connectBroker({ waitMs = 60_000, log = console.log } = {}) {
  const c = cfg();
  if (c?.error) throw new Error(c.error);
  const deadline = Date.now() + waitMs;
  let lastErr;
  for (;;) {
    try {
      const info = await brokerInfo({ force: true });
      try { await revokeStaleTokens(); } catch (err) { log(`[worca] broker: could not revoke older tokens: ${err.message}`); }
      return info;
    } catch (err) {
      lastErr = err;
      if (err.status === 401 || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error(`cannot reach the credential broker: ${lastErr?.message || 'unknown error'}`);
}
