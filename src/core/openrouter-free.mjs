import { createHash } from 'node:crypto';
import { bridgeEvents } from './bridge/telemetry.mjs';
import { openRouterAccount, openRouterKeyInfo } from './bridge/provider-ops.mjs';
import { isOpenRouter } from './bridge/openrouter.mjs';
import { providerConfig, listGlobalModels } from './settings.mjs';
import { listPluginModels } from './plugin-models.mjs';
import { brokerEnabled, brokerInfo, mintSpawnToken, revokeSpawnToken, slotBaseUrl } from './broker-client.mjs';
import { isFreeDailyLimit } from './recoverable-error.mjs';

const READ_TTL_MS = 5 * 60_000;
const READ_TTL_BROKER_MS = 60_000;

export function isOpenRouterFree(us) {
  return !!us && /:free$/i.test(String(us.model || '')) && isOpenRouter(String(us.baseUrl || ''));
}

export function keyAccount(apiKey) {
  return apiKey ? `key:${createHash('sha256').update(String(apiKey)).digest('hex').slice(0, 16)}` : null;
}

export function nextUtcMidnight(now = Date.now()) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export function freeModelIds() {
  const openaiBase = (() => { try { return providerConfig('openai').baseUrl || ''; } catch { return ''; } })();
  const out = [];
  let all = [];
  try { all = [...listGlobalModels(), ...listPluginModels()]; } catch { all = []; }
  for (const m of all) {
    const u = m && m.upstream;
    if (!u || u.provider !== 'openai') continue;
    if (isOpenRouterFree({ model: u.model, baseUrl: u.baseUrl || openaiBase })) out.push(m.id);
  }
  return out;
}

const state = new Map();
const inflight = new Map();

function remember(account, info, now) {
  const fd = info && info.freeDaily;
  if (!fd) { state.set(account, { none: true, readAt: now }); return state.get(account); }
  const s = { used: fd.used, limit: fd.limit, remaining: fd.remaining, readAt: now, resetAt: nextUtcMidnight(now) };
  state.set(account, s);
  return s;
}

export function tallyFreeCall(account, now = Date.now()) {
  const s = account && state.get(account);
  if (!s || s.none) return;
  if (now >= s.resetAt) { state.delete(account); return; }
  s.used = Math.min(s.limit, s.used + 1);
  s.remaining = Math.max(0, s.remaining - 1);
}

export function markFreeDailySpent(account) {
  const s = account && state.get(account);
  if (!s || s.none) return;
  s.used = s.limit;
  s.remaining = 0;
}

bridgeEvents.on('call', (e) => { if (e && e.free && e.account) tallyFreeCall(e.account); });
bridgeEvents.on('failure', (e) => { if (e && e.account && isFreeDailyLimit(e.message)) markFreeDailySpent(e.account); });

async function source(person) {
  if (brokerEnabled()) {
    const info = await brokerInfo();
    const who = info.mode === 'multi' ? person : 'local';
    if (!who || who === 'local' && info.mode === 'multi') return null;
    const base = slotBaseUrl('openrouter');
    if (!base || !(info.slots || []).some((s) => s.id === 'openrouter')) return null;
    return {
      account: `person:${who}`,
      ttl: READ_TTL_BROKER_MS,
      read: async (f) => {
        const minted = await mintSpawnToken({ billTo: who, slots: ['openrouter'], kind: 'aux' });
        try { return await openRouterKeyInfo(`${base}/api/v1`, minted.token, { fetch: f }); } finally { revokeSpawnToken(minted.spawnId); }
      },
    };
  }
  const { base, key } = openRouterAccount();
  if (!key.value) return null;
  return { account: keyAccount(key.value), ttl: READ_TTL_MS, read: (f) => openRouterKeyInfo(base, key.value, { fetch: f }) };
}

export async function freeDailyStatus({ person = null, force = false, fetch: f = globalThis.fetch, now = Date.now } = {}) {
  const models = freeModelIds();
  if (!models.length) return { enabled: false };
  let src;
  try { src = await source(person); } catch (err) { return { enabled: true, known: false, models, reason: err.message }; }
  if (!src) return { enabled: true, known: false, models, reason: 'no OpenRouter key to read' };
  let s = state.get(src.account);
  const t = now();
  if (force || !s || t - s.readAt > src.ttl || (s.resetAt && t >= s.resetAt)) {
    if (!inflight.has(src.account)) {
      inflight.set(src.account, (async () => {
        try { return remember(src.account, await src.read(f), now()); } finally { inflight.delete(src.account); }
      })());
    }
    try { s = await inflight.get(src.account); } catch {}
  }
  if (!s || s.none) return { enabled: true, known: false, models, reason: 'OpenRouter did not report a daily allowance for this key' };
  return {
    enabled: true, known: true, models, used: s.used, limit: s.limit, remaining: s.remaining,
    resetAt: new Date(s.resetAt).toISOString(), readAt: new Date(s.readAt).toISOString(),
  };
}

export function cachedFreeDailyCounts(person = null) {
  let account = null;
  if (brokerEnabled()) account = person ? `person:${person}` : 'person:local';
  else {
    try { account = keyAccount(openRouterAccount().key.value); } catch { account = null; }
  }
  const s = account && state.get(account);
  return s && !s.none ? { used: s.used, limit: s.limit } : {};
}

export function _resetFreeDaily() { state.clear(); inflight.clear(); }
