import { MISSED_POLICIES, parseScheduledFor } from '../shared/schedule/recurrence.mjs';

export const AFTER_POLICIES = ['done', 'any'];
export const TICKET_AFTER_POLICIES = Object.freeze([...AFTER_POLICIES, 'hold']);

const GRACE_MAX_MIN = 10080;
const MAX_FAILURES_MAX = 100;
const wholeUpTo = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;

export function normGrace(v, fallback = 360) {
  const n = Number(v);
  return wholeUpTo(n, GRACE_MAX_MIN) ? n : fallback;
}
export function normMaxFailures(v, fallback = 3) {
  const n = Number(v);
  return wholeUpTo(n, MAX_FAILURES_MAX) ? n : fallback;
}

const answer = (ok, error) => (ok ? { ok: true } : { ok: false, error });
export const checkGraceMin = (value, label) => answer(wholeUpTo(value, GRACE_MAX_MIN), `${label} must be a whole number of minutes from 0 to ${GRACE_MAX_MIN}`);
export const checkMaxFailures = (value, label) => answer(wholeUpTo(value, MAX_FAILURES_MAX), `${label} must be a whole number from 0 to ${MAX_FAILURES_MAX} (0 = never pause)`);
export const checkIfMissed = (value, label) => answer(MISSED_POLICIES.includes(value), `${label} must be one of ${MISSED_POLICIES.join(' | ')}`);
export const checkAfterPolicy = (value, label) => answer(AFTER_POLICIES.includes(value), `${label} must be one of ${AFTER_POLICIES.join(' | ')}`);
export function checkRunAt(value, label, { now = Date.now() } = {}) {
  const at = parseScheduledFor(value);
  if (!at.ok) return answer(false, at.error.replace(/^scheduledFor/, () => label));
  return at.ms < now - 5_000 ? answer(false, `${label} is in the past`) : { ok: true, ms: at.ms };
}
