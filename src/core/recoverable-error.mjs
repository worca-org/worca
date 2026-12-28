import { isValidTimeZone, zonedParts, zonedToUtc } from '../shared/schedule/recurrence.mjs';
import { LIMIT_RESUME_MARGIN_MS, untilText } from '../shared/limit-text.mjs';

export { LIMIT_RESUME_MARGIN_MS, untilText };

export function classifyError(err) {
  if (err && typeof err === 'object' && err.errorClass !== undefined) return err.errorClass;
  const msg = String((err && err.message) || err || '');
  if (BROKER_AUTH_RE.test(msg)) return 'auth';
  if (FREE_DAILY_RE.test(msg)) return 'usage_limit';
  return classifyEngineError(msg, CLAUDE_ERRORS);
}

const CLAUDE_ERRORS = Object.freeze({
  auth: /\b401\b|invalid authentication|authentication_error|failed to authenticate|please run .*login|not logged in/i,
  model: /no access to this model|isn't described by this version's model catalog|model not found/i,
  usageLimit: /\bsession limit\b|hit your[^.]*\blimit\b|reached your[^.]*\blimit\b|\blimit\b[^.]*\bresets?\b/i,
  quota: /usage limit/i,
  network: /closed mid-response|response above may be incomplete/i,
});

const RATE_LIMIT_RE = /\b429\b|\b529\b|rate.?limit|too many requests|overloaded/i;
const QUOTA_RE = /credit balance|quota|billing|payment required/i;
const EMPTY_CODE_RE = /insufficient_quota/i;
const EMPTY_WORDS_RE = /exceeded your current quota/i;
const LIMIT_WINDOW_RE = /quota exceeded for|quota.?metric|retry(?:ing)? in\b|rate[- ]limits\b|RESOURCE_EXHAUSTED|generativelanguage|per.?(?:minute|day)/i;
const accountEmpty = (text) => EMPTY_CODE_RE.test(text) || (EMPTY_WORDS_RE.test(text) && !LIMIT_WINDOW_RE.test(text));
const NETWORK_RE = /ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|EPIPE|socket hang up|fetch failed|network|connection (refused|reset|closed|error)|\btimed?[ -]?out\b|\btimeout\b|BodyTimeoutError|HeadersTimeoutError|UND_ERR_(?:BODY|HEADERS)_TIMEOUT|\b50[0234]\b|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout/i;

export function classifyEngineError(msg, { auth, model, modelFirst = false, usageLimit, rateLimit, quota, network } = {}) {
  const text = String(msg ?? '');
  const hit = (re) => !!re && re.test(text);
  if (modelFirst && hit(model)) return 'model';
  if (hit(auth)) return 'auth';
  if (!modelFirst && hit(model)) return 'model';
  if (hit(usageLimit)) return 'usage_limit';
  if (accountEmpty(text)) return 'quota';
  if (hit(RATE_LIMIT_RE) || hit(rateLimit)) return 'rate_limit';
  if (hit(QUOTA_RE) || hit(quota)) return 'quota';
  if (hit(NETWORK_RE) || hit(network)) return 'network';
  return null;
}

const SHARED_POOL_RE = /rate-limited upstream|upstream_provider_shared_pool/i;

export function isSharedPoolRateLimit(err) {
  const msg = String((err && typeof err === 'object' ? err.message : err) ?? '');
  return SHARED_POOL_RE.test(msg);
}

export function rateLimitHint(err) {
  if (!isSharedPoolRateLimit(err)) return '';
  return "the provider's shared free pool is saturated; every user of this free model shares it, " +
    "so this is not worca's max-concurrent setting. Use the paid variant, add your own provider key " +
    '(BYOK) on the provider, or give the model a fallback model list';
}

const FREE_DAILY_RE = /openrouter_free_tier_daily|free-models-per-day/i;
const FREE_DAILY_RESET_RE = /resets (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/;

export function isFreeDailyLimit(err) {
  const msg = String((err && typeof err === 'object' ? err.message : err) ?? '');
  return FREE_DAILY_RE.test(msg);
}

export function freeDailyResetAt(err, now = Date.now()) {
  const msg = String((err && typeof err === 'object' ? err.message : err) ?? '');
  const m = FREE_DAILY_RESET_RE.exec(msg);
  const named = m ? Date.parse(m[1]) : NaN;
  if (Number.isFinite(named) && named > now) return named;
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

const LIMIT_RESET_MAX_AHEAD_MS = 8 * 24 * 3_600_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const LIMIT_AT_RE = new RegExp(
  String.raw`\b(?:resets?|try again)\s+(?:at\s+)?`
  + String.raw`(?:(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+(?:at\s+)?`
  + String.raw`|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?(?:at\s+)?)?`
  + String.raw`(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?(?:m\b\.?)?(?![\d:])`
  + String.raw`(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+)\))?`,
  'i');
const LIMIT_IN_RE = /\b(?:try again|resets?|refresh(?:es)?)\s+in\s+((?:\d+\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[dhms])(?![a-z])[\s,]*(?:and\s+)?)+)/i;
const LIMIT_ISO_RE = /\b(?:resets?|try again)\s+(?:at\s+)?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/i;

function serverTimeZone() {
  try { const tz = Intl.DateTimeFormat().resolvedOptions().timeZone; return isValidTimeZone(tz) ? tz : 'UTC'; }
  catch { return 'UTC'; }
}

export function limitScopeOf(detail) {
  const s = String(detail ?? '');
  return /hit your (fable|mythos|opus|sonnet|haiku)\b[^.]*\blimit|exhausted your quota on this model/i.test(s) ? 'model' : 'connection';
}

export function limitResetAt(err, { now = Date.now(), tz = serverTimeZone() } = {}) {
  try {
    const msg = String((err && typeof err === 'object' ? err.message : err) ?? '');
    if (!msg) return null;
    const within = (t) => (Number.isFinite(t) && t > now && t - now <= LIMIT_RESET_MAX_AHEAD_MS ? t : null);
    if (isFreeDailyLimit(msg)) return within(freeDailyResetAt(msg, now));
    const isoMatch = LIMIT_ISO_RE.exec(msg);
    if (isoMatch) {
      const t = Date.parse(isoMatch[1]);
      if (Number.isFinite(t)) return within(t);
    }
    const rel = LIMIT_IN_RE.exec(msg);
    if (rel) {
      let ms = 0;
      for (const [, n, unit] of rel[1].matchAll(/(\d+)\s*(days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[dhms])/gi)) {
        ms += Number(n) * ({ d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 })[unit[0].toLowerCase()];
      }
      return ms > 0 ? within(now + ms) : null;
    }
    const m = LIMIT_AT_RE.exec(msg);
    if (!m) return null;
    const [, wd, mon, dayStr, yearStr, hStr, minStr, ap, zone] = m;
    let hh = Number(hStr);
    const mm = minStr == null ? 0 : Number(minStr);
    if (mm > 59) return null;
    if (ap) {
      if (hh < 1 || hh > 12) return null;
      hh = (hh % 12) + (ap.toLowerCase() === 'p' ? 12 : 0);
    } else {
      if (minStr == null || hh > 23) return null;
    }
    const zoneTz = zone && isValidTimeZone(zone) ? zone : tz;
    const today = zonedParts(now, zoneTz);
    if (mon) {
      const mo = MONTHS.indexOf(mon.toLowerCase()) + 1;
      const d = Number(dayStr);
      const years = yearStr ? [Number(yearStr)] : [today.y, today.y + 1];
      for (const y of years) {
        const t = zonedToUtc({ y, m: mo, d, hh, mm }, zoneTz);
        if (zonedParts(t, zoneTz).d !== d) return null;
        if (t > now) return within(t);
      }
      return null;
    }
    const base = Date.UTC(today.y, today.m - 1, today.d);
    let add = 0;
    let step = 1;
    if (wd) {
      const todayDow = (new Date(base).getUTCDay() + 6) % 7;
      add = (WEEKDAYS.indexOf(wd.toLowerCase()) - todayDow + 7) % 7;
      step = 7;
    }
    for (const k of [0, 1]) {
      const c = new Date(base + (add + k * step) * 86_400_000);
      const t = zonedToUtc({ y: c.getUTCFullYear(), m: c.getUTCMonth() + 1, d: c.getUTCDate(), hh, mm }, zoneTz);
      if (t > now) return within(t);
    }
    return null;
  } catch {
    return null;
  }
}

export function freeDailyHint(err, { now = Date.now(), used = null, limit = null } = {}) {
  if (!isFreeDailyLimit(err)) return '';
  const at = freeDailyResetAt(err, now);
  const hhmm = new Date(at).toISOString().slice(11, 16);
  const count = Number.isFinite(limit) && limit > 0 ? ` (${Number.isFinite(used) ? used : limit} / ${limit})` : '';
  return `OpenRouter's free-model requests for today are used up${count}; they reset at ${hhmm} UTC, in ${untilText(at - now)}. ` +
    'Resume after the reset, or switch this step to a paid model';
}

const BROKER_RE = /worca-broker:/i;
const BROKER_AUTH_RE = /worca-broker: (?:no .+ for \S+|your .+ was rejected|.+ key for \S+: |token expired or revoked|no token|this action has no signed-in person|cannot get a token)/i;

export function isBrokerError(err) {
  const msg = String((err && typeof err === 'object' ? err.message : err) ?? '');
  return BROKER_RE.test(msg);
}

export function brokerHint(err, cls = classifyError(err)) {
  if (!isBrokerError(err)) return '';
  if (cls === 'auth') return 'the credential broker refused this spawn: add or replace the key on the key page (Settings › My credentials links to it), then resume';
  if (cls === 'quota') return 'a spending cap on the credential broker was reached: raise it on the key page or wait for the reset, then resume';
  return '';
}

const CLASS_ORDER = ['cli', 'auth', 'model', 'usage_limit', 'rate_limit', 'quota', 'network'];

export function strongestClass(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  return CLASS_ORDER.indexOf(a) <= CLASS_ORDER.indexOf(b) ? a : b;
}
