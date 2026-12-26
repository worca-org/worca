import { liveCostRates, estimateCost, isPriceableUsage } from './config.mjs';

export const RECONCILE_ABS_USD = 0.001;
export const RECONCILE_REL = 0.02;
export const RECONCILE_EST_ABS_USD = 0.01;
export const RECONCILE_EST_REL = 0.15;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const first = (u, keys) => { for (const k of keys) if (u[k] != null) return num(u[k]); return 0; };
const SHORT_KEYS = ['in', 'out', 'cr', 'cw'];

export function usageTokens(u) {
  const o = u && typeof u === 'object' ? u : {};
  return {
    in: first(o, ['input_tokens', 'in', 'input']),
    out: first(o, ['output_tokens', 'out', 'output']),
    cr: first(o, ['cache_read_input_tokens', 'cr', 'cacheRead']),
    cw: first(o, ['cache_creation_input_tokens', 'cw', 'cacheCreation']),
  };
}

export function priceUsage(model, usage, { ratesFor = liveCostRates } = {}) {
  const o = usage && typeof usage === 'object' ? usage : null;
  if (!o || !(isPriceableUsage(o) || SHORT_KEYS.some((k) => o[k] != null))) return NaN;
  const rates = ratesFor(model);
  if (!rates) return NaN;
  const t = usageTokens(o);
  return estimateCost({ ...o, input_tokens: t.in, output_tokens: t.out, cache_read_input_tokens: t.cr, cache_creation_input_tokens: t.cw }, rates);
}

export function toleranceFor(harnessUsd, { abs = RECONCILE_ABS_USD, rel = RECONCILE_REL } = {}) {
  return Math.max(abs, rel * Math.abs(harnessUsd));
}

export function estimateMemberUsd({ memberUsage, memberModel, investigators = [], ratesFor } = {}) {
  const parts = [[memberModel, memberUsage], ...(Array.isArray(investigators) ? investigators : []).map((i) => [i?.resolvedModel, i?.usage])];
  let sum = 0;
  let priced = false;
  for (const [model, usage] of parts) {
    const p = priceUsage(model, usage, { ratesFor });
    if (Number.isFinite(p)) { sum += p; priced = true; }
  }
  return priced ? sum : NaN;
}

export function splitTurnCost({ deltaUsd, bridgeUsd, hostUsage, hostModel, memberUsage, memberModel, investigators = [], hookUsd, engineCost, ratesFor } = {}) {
  const h = priceUsage(hostModel, hostUsage, { ratesFor });
  const hostPriced = Number.isFinite(h);
  const estimateUsd = estimateMemberUsd({ memberUsage, memberModel, investigators, ratesFor });
  const H = (x) => (hostPriced ? Math.min(Math.max(h, 0), x) : 0);
  const row = (memberUsd, hostOverheadUsd, costSource) => ({ memberUsd, hostOverheadUsd, costSource, hostPriced, estimateUsd });
  if (Number.isFinite(bridgeUsd)) return row(bridgeUsd - H(bridgeUsd), H(bridgeUsd), 'bridge');
  if (Number.isFinite(deltaUsd)) return row(deltaUsd - H(deltaUsd), H(deltaUsd), 'harness');
  if (Number.isFinite(hookUsd)) return row(hookUsd, hostPriced ? h : 0, 'hook');
  if (engineCost !== false && Number.isFinite(estimateUsd)) return row(estimateUsd, hostPriced ? h : 0, 'estimate');
  return row(null, null, 'none');
}

export function splitCarried({ deltaUsd, cutUsd } = {}) {
  const carriedUsd = Number.isFinite(cutUsd) && Number.isFinite(deltaUsd) ? Math.min(Math.max(cutUsd, 0), Math.max(deltaUsd, 0)) : 0;
  return { carriedUsd, restUsd: deltaUsd - carriedUsd };
}

export function reconcileTurn({ memberUsd, hookUsd, estimateUsd, costSource } = {}) {
  const checks = [];
  if (costSource === 'harness' || costSource === 'bridge') {
    const check = (method, otherUsd, tolerance) => checks.push({ method, harnessUsd: memberUsd, otherUsd, tolerance, ok: Math.abs(otherUsd - memberUsd) <= tolerance });
    if (Number.isFinite(hookUsd)) check('hook', hookUsd, toleranceFor(memberUsd));
    if (Number.isFinite(estimateUsd)) check('estimate', estimateUsd, toleranceFor(memberUsd, { abs: RECONCILE_EST_ABS_USD, rel: RECONCILE_EST_REL }));
  }
  return { ok: checks.every((c) => c.ok), checks };
}

export function reconcileEpoch({ epoch, openingUsd, lastCumulativeUsd, bookedHarnessUsd } = {}) {
  const known = Number.isFinite(lastCumulativeUsd);
  if (!known && !Number.isFinite(bookedHarnessUsd)) return { epoch, harnessTotalUsd: null, bookedUsd: null, tolerance: null, ok: true };
  const harnessTotalUsd = known ? lastCumulativeUsd - (Number.isFinite(openingUsd) ? openingUsd : 0) : 0;
  const bookedUsd = Number.isFinite(bookedHarnessUsd) ? bookedHarnessUsd : 0;
  const tolerance = toleranceFor(harnessTotalUsd);
  return { epoch, harnessTotalUsd, bookedUsd, tolerance, ok: Math.abs(harnessTotalUsd - bookedUsd) <= tolerance };
}

export const sumUsage = (a, b) => ({
  input_tokens: (Number(a?.input_tokens) || 0) + (Number(b?.input_tokens) || 0),
  output_tokens: (Number(a?.output_tokens) || 0) + (Number(b?.output_tokens) || 0),
});
