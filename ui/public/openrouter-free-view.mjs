import { untilText } from '../../src/shared/limit-text.mjs';

export const FREE_LOW_AT = 0.1;
export const FREE_RUN_DEFAULT = 90;

export function utcClock(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(11, 16)} UTC` : '';
}

export function freeLevel(s) {
  if (!s || !s.known || !(s.limit > 0)) return 'ok';
  if (s.remaining <= 0) return 'out';
  return s.remaining / s.limit < FREE_LOW_AT ? 'low' : 'ok';
}

export function runFreeRequests(steps) {
  return (Array.isArray(steps) ? steps : []).reduce((n, s) => n + (Number.isFinite(s?.bridgeFreeCalls) ? s.bridgeFreeCalls : 0), 0);
}

export function freeRequestsSuffix(steps) {
  const n = runFreeRequests(steps);
  return n > 0 ? ` · ${n} free request${n === 1 ? '' : 's'}` : '';
}

export function typicalFreeRun(runs, { max = 10 } = {}) {
  const done = new Set(['completed', 'failed', 'stopped']);
  const counts = (Array.isArray(runs) ? runs : [])
    .filter((r) => r && done.has(r.status))
    .map((r) => runFreeRequests(r.steps))
    .filter((n) => n > 0)
    .slice(0, max)
    .sort((a, b) => a - b);
  if (!counts.length) return FREE_RUN_DEFAULT;
  const mid = Math.floor(counts.length / 2);
  return counts.length % 2 ? counts[mid] : Math.round((counts[mid - 1] + counts[mid]) / 2);
}

export function newRunFreeWarning(s, { typical = FREE_RUN_DEFAULT, usesFree = false, now = Date.now() } = {}) {
  if (!usesFree || !s || !s.known || s.remaining >= typical) return null;
  const reset = Date.parse(s.resetAt || '');
  const when = Number.isFinite(reset) ? ` (resets ${utcClock(s.resetAt)}, in ${untilText(reset - now)})` : '';
  if (s.remaining <= 0) return `No OpenRouter free requests left today${when}: a free model would pause at its first call. Pick a paid model, or start after the reset.`;
  return `${s.remaining} OpenRouter free request${s.remaining === 1 ? '' : 's'} left today${when}; a run here usually needs ~${typical}.`;
}

export function providerFreeLine(s, { now = Date.now() } = {}) {
  if (!s || !s.known) return '';
  const reset = Date.parse(s.resetAt || '');
  const when = Number.isFinite(reset) ? ` · resets ${utcClock(s.resetAt)} (in ${untilText(reset - now)})` : '';
  return `Free-model requests today: ${s.remaining} of ${s.limit} left${when}.`;
}

export function freeDailyRow(s, { now = Date.now() } = {}) {
  if (!s || !s.enabled || !s.known) return null;
  const level = freeLevel(s);
  const reset = Date.parse(s.resetAt || '');
  const title = `OpenRouter free-model requests left today: ${s.remaining} of ${s.limit}` +
    (Number.isFinite(reset) ? ` · resets ${utcClock(s.resetAt)}, in ${untilText(reset - now)}` : '') +
    '. Every model call on a :free model is one request' +
    (level === 'out' ? '. Used up: free models pause until the reset.' : '');
  return { text: `${s.remaining} / ${s.limit}`, tone: level === 'low' ? 'warn' : level === 'out' ? 'over' : '', title };
}
