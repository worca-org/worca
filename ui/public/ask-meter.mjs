import { fmtUsd as usdText } from '../../src/shared/format.mjs';

export function fmtTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1000 ? `${n} tok` : `${(n / 1000).toFixed(1)}k tok`;
}
export const CTX_COMPACT_BUFFER = 33000;
export const CTX_WARN = 0.75;
export const CTX_HIGH = 0.9;
export const CTX_COST_HINT = 200000;
export const validWindow = (w) => Number.isInteger(w) && w > 0;
export const kTok = (n) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`);

export function fmtWindow(w) {
  if (!validWindow(w)) return null;
  if (w >= 1e6) return `${+(w / 1e6).toFixed(1)}M`;
  if (w >= 1000) return `${+(w / 1000).toFixed(1)}k`;
  return String(w);
}
export function ctxTrigger(w) {
  if (!validWindow(w)) return null;
  return w > 2 * CTX_COMPACT_BUFFER ? w - CTX_COMPACT_BUFFER : w;
}
export function ctxLevel(ctx, w) {
  const t = ctxTrigger(w);
  if (!t || !Number.isFinite(ctx) || ctx <= 0) return null;
  const r = ctx / t;
  return r >= CTX_HIGH ? 'high' : r >= CTX_WARN ? 'warn' : 'ok';
}
export function ctxPercent(ctx, w) {
  return validWindow(w) && Number.isFinite(ctx) && ctx > 0 ? Math.round((ctx / w) * 100) : null;
}
export function fmtCtx(n, w) {
  if (!Number.isFinite(n) || n <= 0) return null;
  const win = fmtWindow(w);
  return win ? `${kTok(n)} / ${win} ctx` : `${kTok(n)} ctx`;
}
export function ctxTitle(ctx, w) {
  if (!Number.isFinite(ctx) || ctx <= 0) return null;
  const parts = [];
  const pct = ctxPercent(ctx, w);
  if (pct != null) {
    if (ctxLevel(ctx, w) === 'high') parts.push('Compaction soon.');
    parts.push(`${pct}% of the ${fmtWindow(w)} context window. Automatic compaction starts around ${fmtWindow(ctxTrigger(w))}.`);
  }
  if (ctx >= CTX_COST_HINT) parts.push(`Each message re-sends about ${(ctx / 1000).toFixed(1)}k tokens.`);
  return parts.length ? parts.join(' ') : null;
}
export function fmtShare(n, w) {
  return validWindow(w) && Number.isFinite(n) && n >= 0 ? `${((n / w) * 100).toFixed(1)}%` : null;
}
export function ctxBreakdown(ctx, w) {
  if (!validWindow(w) || !Number.isFinite(ctx) || ctx <= 0) return null;
  const trigger = ctxTrigger(w);
  const buffer = w - trigger;
  return {
    used: ctx, buffer, free: Math.max(0, w - ctx - buffer), untilCompact: Math.max(0, trigger - ctx),
    pct: ctxPercent(ctx, w), level: ctxLevel(ctx, w),
  };
}
export function fmtUsd(x) {
  return Number.isFinite(x) ? usdText(x, { round: 'fixed' }) : null;
}
