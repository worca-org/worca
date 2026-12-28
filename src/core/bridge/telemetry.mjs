import { EventEmitter } from 'node:events';

export const bridgeEvents = new EventEmitter();
bridgeEvents.setMaxListeners(50);

const calls = new Map();
const MAX_TAGS = 5000;

function slot(tag) {
  const k = tag || '';
  let s = calls.get(k);
  if (!s) {
    if (calls.size >= MAX_TAGS) calls.delete(calls.keys().next().value);
    s = { initiated: 0, continued: 0, errors: 0, free: 0 };
    calls.set(k, s);
  }
  return s;
}

export function recordBridgeCall({ tag, catalogId, provider, api, initiator, free = false, account = null }) {
  const s = slot(tag);
  if (initiator === 'agent') s.continued += 1; else s.initiated += 1;
  if (free) s.free += 1;
  bridgeEvents.emit('call', { tag: tag || '', catalogId, provider, api, initiator, free, account });
}

export function recordBridgeError({ tag, catalogId, provider, status, message, account = null }) {
  slot(tag).errors += 1;
  bridgeEvents.emit('failure', { tag: tag || '', catalogId, provider, status, message, account });
}

export function bridgeCallsFor(tag) {
  const s = calls.get(tag || '');
  return s ? { ...s } : { initiated: 0, continued: 0, errors: 0, free: 0 };
}

const costs = new Map();

export function recordBridgeCost({ tag, costUsd }) {
  const n = Number(costUsd);
  if (costUsd == null || !Number.isFinite(n) || n < 0) return;
  const k = tag || '';
  let c = costs.get(k);
  if (!c) {
    if (costs.size >= MAX_TAGS) costs.delete(costs.keys().next().value);
    c = { costUsd: 0, calls: 0 };
    costs.set(k, c);
  }
  c.costUsd = Math.round((c.costUsd + n) * 1e9) / 1e9;
  c.calls += 1;
}

export function bridgeCostFor(tag) {
  const c = costs.get(tag || '');
  return c ? { ...c } : null;
}

export function forgetBridgeTag(tag) { calls.delete(tag || ''); costs.delete(tag || ''); }

export function _resetBridgeTelemetry() { calls.clear(); costs.clear(); }
