// src/shared/shape/feature-bar.mjs — Shaper small runs, slice 9 (R-arch-2): the one fill of a flag-started feature's bars,
// the Overview card's runs bar and the thin line under its Runs list row. With the Verifier the check is one more stretch
// after the runs, so a bar is full only once every run is done and the newest check passed. Pure and browser-safe, with
// no markup: both surfaces paint its fill and its progressbar values.

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * The bar of a feature. `verifier` false: today's bar (the group fill, `done` of `total`). `verifier` true: the check is
 * one more stretch, so the bar is short of full until every run is done and `check` (the newest check row) passed.
 * Never throws and never returns null: bad numbers read 0, and `done` stays within `[0, total]`.
 * @param {{done?: number, total?: number, fraction?: number, verifier?: boolean, check?: {state?: string}|null}} input
 * @returns {{fill: number, full: boolean, label: string, valueNow: number, valueMax: number, valueText: string}}
 */
export function featureBar({ done, total, fraction, verifier = false, check = null } = {}) {
  const T = Math.max(0, Math.floor(num(total)));
  const d = clamp(Math.floor(num(done)), 0, T);
  const f = clamp(num(fraction), 0, 1);
  const counted = `${d} of ${plural(T, 'run')} done`;
  if (verifier !== true) return out(f, counted, d, T);
  const allDone = T >= 1 && d === T;
  const state = check && typeof check === 'object' ? check.state : null;
  const passed = allDone && state === 'passed';
  const skipped = allDone && state === 'skipped';
  const all = T === 1 ? 'The run is done' : `All ${T} runs done`;
  if (skipped) return out(1, all, T + 1, T + 1);
  const label = !allDone ? counted : passed ? `${all} · checked` : state === 'verifying' ? `${all} · the Verifier is checking` : `${T} of ${plural(T, 'run')} done`;
  return out(passed ? 1 : (f * T) / (T + 1), label, d + (passed ? 1 : 0), T + 1);
}

function out(fill, label, valueNow, valueMax) {
  return { fill, full: fill === 1, label, valueNow, valueMax, valueText: label };
}

/** featureBar of a Runs list group row: its count, its group fill, `smallRuns` as the Verifier rule and its newest check. */
export function featureBarOf(row) {
  const m = row && typeof row === 'object' && row.model && typeof row.model === 'object' ? row.model : null;
  if (!m) return featureBar({});
  const count = m.count || {};
  const checks = Array.isArray(row.checks) ? row.checks : [];
  return featureBar({ done: count.done, total: count.total, fraction: m.progress?.fraction ?? 0, verifier: row.smallRuns === true,
    check: checks.at(-1) ?? (row.noCriteria === true ? { state: 'skipped' } : null) });
}
