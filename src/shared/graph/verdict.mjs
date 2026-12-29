export const SEVERITIES = ['critical', 'major', 'minor', 'suggestion'];

export const BLOCKING = new Set(['critical', 'major']);

const SEVERITY_ALIASES = Object.freeze({
  blocker: 'critical', p0: 'critical', severe: 'critical', fatal: 'critical',
  high: 'major', p1: 'major', important: 'major',
  low: 'minor', p3: 'minor', nit: 'minor', nitpick: 'minor', trivial: 'minor',
  info: 'suggestion', suggest: 'suggestion', optional: 'suggestion',
});

const severityOf = (value) => {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return SEVERITIES.includes(v) ? v : (SEVERITY_ALIASES[v] || null);
};

export function isKnownSeverity(value) {
  return severityOf(value) !== null;
}

export function normalizeSeverity(value) {
  return severityOf(value) || 'major';
}

export function hasBlocking(review) {
  if (review?.recheck === true) return true;
  if (review?.verdict === 'request_changes' && Number.isInteger(review.openBefore) && review.openBefore >= 1) return true;
  if (!review || !Array.isArray(review.issues)) return false;
  return review.issues.some((i) => BLOCKING.has(normalizeSeverity(i?.severity)));
}

export function blockingIssues(review) {
  if (!review || !Array.isArray(review.issues)) return [];
  return review.issues.filter((i) => BLOCKING.has(normalizeSeverity(i?.severity)));
}

export function withRecheck(review, ordinal) {
  if (!review || ordinal !== 1 || !Array.isArray(review.fixed)) return review;
  return review.fixed.some((i) => BLOCKING.has(normalizeSeverity(i?.severity))) ? { ...review, recheck: true } : review;
}

export const STOP_REASON_MAX = 2000;

export function stoppedOf(value) {
  if (value === null || value === undefined || value === false) return null;
  if (typeof value !== 'object' || Array.isArray(value) || typeof value.reason !== 'string') return undefined;
  const reason = value.reason.replace(/\s+/g, ' ').trim();
  if (!reason) return undefined;
  return { reason: reason.length > STOP_REASON_MAX ? `${reason.slice(0, STOP_REASON_MAX - 1).trimEnd()}…` : reason };
}

export function isStopped(review) {
  const r = review?.stopped?.reason;
  return typeof r === 'string' && r !== '';
}
