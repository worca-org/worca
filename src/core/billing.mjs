import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();

export function normalizeBillTo(v) {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!s) return null;
  if (s === 'local') return 'local';
  return /^[^\s@<>]{1,200}@[^\s@<>]{1,200}$/.test(s) ? s : null;
}

export function withBillTo(billTo, fn, { owner } = {}) {
  const b = normalizeBillTo(billTo);
  return als.run({ billTo: b, owner: owner === undefined ? b : normalizeBillTo(owner) }, fn);
}

export function currentBillTo() {
  return als.getStore()?.billTo ?? null;
}

export function currentOwner() {
  const s = als.getStore();
  return s ? (s.owner ?? s.billTo ?? null) : null;
}

export function resolveBillTo(explicit, env = process.env) {
  return normalizeBillTo(explicit) || currentBillTo() || normalizeBillTo(env.WORCA_BROKER_SYSTEM_BILL_TO) || null;
}
