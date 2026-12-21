// src/core/boot-steps.mjs — the web server's boot work, one step at a time. A step that fails is one log line, never
// the end of the boot: bootMaintenance runs its sweeps through runBootStep, and the background loops started after
// listen go through startQuietly.

import { errText, firstLine } from '../shared/error-text.mjs';

/**
 * Runs one boot step and keeps its result in `summary[key]`, or what `report(result)` returns when it returns a
 * value (a report may only log). A throw or a rejection, the report's included, logs one error line naming the step
 * and keeps `fallback` when one is given; the boot goes on either way.
 *
 * A `run` that answers synchronously is finished before this returns (it then returns undefined), so a caller can
 * run it before its own first await; an async one returns a promise that never rejects.
 * @param {Record<string, unknown>} summary
 * @param {{ key?: string, label: string, run: () => unknown, report?: (result: any) => unknown, fallback?: unknown }} step
 * @returns {Promise<void> | undefined}
 */
export function runBootStep(summary, { key, label, run, report, fallback }) {
  const keep = (result) => {
    const told = typeof report === 'function' ? report(result) : undefined;
    if (key) summary[key] = told === undefined ? result : told;
  };
  const fail = (err) => {
    console.error(`[worca-ui] ${label} failed: ${errText(err)}`);
    if (key && fallback !== undefined) summary[key] = fallback;
  };
  try {
    const out = run();
    if (out && typeof out.then === 'function') return Promise.resolve(out).then(keep).catch(fail);
    keep(out);
  } catch (err) {
    fail(err);
  }
  return undefined;
}

/**
 * Starts one background loop. A throw or a rejection is one line on `log` (console.warn unless given; null says
 * nothing) and never reaches the caller. The starter's own answer comes back: a promise for an async starter, which
 * then never rejects.
 * @param {string} label
 * @param {() => unknown} fn
 * @param {{ log?: ((line: string) => void) | null }} [options]
 */
export function startQuietly(label, fn, { log = console.warn } = {}) {
  const say = (err) => { if (typeof log === 'function') log(`[worca-ui] ${label}: ${firstLine(err, 500)}`); };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return Promise.resolve(out).catch((err) => { say(err); return undefined; });
    return out;
  } catch (err) {
    say(err);
    return undefined;
  }
}
