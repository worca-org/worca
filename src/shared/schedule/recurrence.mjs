export const WEEKDAYS = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'];
const WD_LONG = { mo: 'Monday', tu: 'Tuesday', we: 'Wednesday', th: 'Thursday', fr: 'Friday', sa: 'Saturday', su: 'Sunday' };
const WD_SHORT = { mo: 'Mon', tu: 'Tue', we: 'Wed', th: 'Thu', fr: 'Fri', sa: 'Sat', su: 'Sun' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const OVERLAP_POLICIES = ['skip', 'start', 'queue'];
export const MISSED_POLICIES = ['run', 'skip'];
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_SCAN_DAYS = 366 * 12;
export const MIN_SPACING_MINUTES = 15;
const MAX_TIMES = 96;

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

const _fmtCache = new Map();
function partsFormatter(tz) {
  let f = _fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    _fmtCache.set(tz, f);
  }
  return f;
}

export function zonedParts(ms, tz) {
  const out = {};
  for (const p of partsFormatter(tz).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return { y: out.year, m: out.month, d: out.day, hh: out.hour % 24, mm: out.minute, ss: out.second };
}

function tzOffsetMs(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(ms / 1000) * 1000;
}

export function zonedToUtc({ y, m, d, hh, mm }, tz) {
  const wall = Date.UTC(y, m - 1, d, hh, mm, 0);
  const offs = [...new Set([tzOffsetMs(wall - 86400000, tz), tzOffsetMs(wall + 86400000, tz), tzOffsetMs(wall, tz)])];
  const hits = [];
  for (const off of offs) {
    const t = wall - off;
    const p = zonedParts(t, tz);
    if (p.y === y && p.m === m && p.d === d && p.hh === hh && p.mm === mm) hits.push(t);
  }
  if (hits.length) return Math.min(...hits);
  return wall - Math.min(...offs);
}

function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
export function isRealDate(y, m, d) {
  return Number.isInteger(y) && Number.isInteger(m) && Number.isInteger(d) && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}
const notRealDate = (label, y, m, d) => `${label}: "${y}-${pad(m)}-${pad(d)}" is not a valid date`;
function dowIndex(y, m, d) { return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; }
function weekdayKey(y, m, d) { return WEEKDAYS[dowIndex(y, m, d)]; }
function civilDayNumber(y, m, d) { return Math.floor(Date.UTC(y, m - 1, d) / 86400000); }
function parseDate(s) { const r = DATE_RE.exec(String(s || '')); return r ? { y: +r[1], m: +r[2], d: +r[3] } : null; }
function pad(n) { return String(n).padStart(2, '0'); }
export function civilDate({ y, m, d }) { return `${y}-${pad(m)}-${pad(d)}`; }
export function localDate(ms, tz) { return civilDate(zonedParts(ms, tz)); }

function toMinutes(s) { const r = TIME_RE.exec(String(s ?? '')); return r ? Number(r[1]) * 60 + Number(r[2]) : null; }
function hhmm(min) { return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`; }

export function isSubDaily(rule) { return !!(rule && (Array.isArray(rule.times) || rule.step)); }

export function daySlots(rule) {
  if (Array.isArray(rule.times)) return rule.times.map(toMinutes);
  if (rule.step) {
    const out = [];
    for (let m = toMinutes(rule.step.from); m <= toMinutes(rule.step.to); m += rule.step.minutes) out.push(m);
    return out;
  }
  return [toMinutes(rule.time)];
}

function hasConsecutiveDays(rule) {
  if (rule.freq === 'daily') return rule.interval === 1;
  if (rule.freq === 'weekly') {
    const idx = rule.weekdays.map((d) => WEEKDAYS.indexOf(d));
    if (idx.some((i) => idx.includes(i + 1))) return true;
    return rule.interval === 1 && idx.includes(6) && idx.includes(0);
  }
  return false;
}

function spacingError(rule) {
  const head = `Runs must be at least ${MIN_SPACING_MINUTES} minutes apart`;
  if (rule.step && rule.step.minutes < MIN_SPACING_MINUTES) return `${head}: every ${rule.step.minutes} minute${rule.step.minutes === 1 ? '' : 's'} is too often`;
  const slots = daySlots(rule);
  for (let i = 1; i < slots.length; i++) {
    const gap = slots[i] - slots[i - 1];
    if (gap < MIN_SPACING_MINUTES) return `${head}: ${hhmm(slots[i - 1])} and ${hhmm(slots[i])} are ${gap} minutes apart`;
  }
  if (slots.length > 1 && hasConsecutiveDays(rule)) {
    const gap = 1440 - slots[slots.length - 1] + slots[0];
    if (gap < MIN_SPACING_MINUTES) return `${head}: ${hhmm(slots[slots.length - 1])} and ${hhmm(slots[0])} the next day are ${gap} minutes apart`;
  }
  return null;
}

export function normalizeRule(input, { todayLocal = null } = {}) {
  const r = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  if (!r) return { ok: false, error: 'repeat.rule must be an object' };
  const freq = String(r.freq || '').toLowerCase();
  if (!['daily', 'weekly', 'monthly'].includes(freq)) return { ok: false, error: 'rule.freq must be daily, weekly or monthly' };
  const interval = r.interval == null ? 1 : Number(r.interval);
  if (!Number.isInteger(interval) || interval < 1 || interval > 365) return { ok: false, error: 'rule.interval must be a whole number from 1 to 365' };
  const given = [r.time != null && r.time !== '', r.times != null, r.step != null].filter(Boolean).length;
  if (given > 1) return { ok: false, error: 'rule takes one of time, times or step, not several' };
  if (!isValidTimeZone(r.tz)) return { ok: false, error: `rule.tz is not a known timezone: ${r.tz ?? '(missing)'}` };
  const out = { freq, interval };
  if (r.times != null) {
    if (!Array.isArray(r.times) || !r.times.length) return { ok: false, error: 'rule.times needs at least one HH:MM time' };
    const mins = r.times.map(toMinutes);
    if (mins.some((x) => x == null)) return { ok: false, error: 'rule.times must be HH:MM (24-hour) times' };
    const uniq = [...new Set(mins)].sort((a, b) => a - b);
    if (uniq.length > MAX_TIMES) return { ok: false, error: `rule.times takes at most ${MAX_TIMES} times` };
    if (uniq.length === 1) out.time = hhmm(uniq[0]);
    else out.times = uniq.map(hhmm);
  } else if (r.step != null) {
    const st = r.step && typeof r.step === 'object' && !Array.isArray(r.step) ? r.step : null;
    if (!st) return { ok: false, error: 'rule.step must be an object { minutes, from?, to? }' };
    const minutes = Number(st.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return { ok: false, error: `rule.step.minutes must be a whole number of minutes from ${MIN_SPACING_MINUTES} to 1440` };
    const from = st.from == null || st.from === '' ? 0 : toMinutes(st.from);
    const to = st.to == null || st.to === '' ? 1439 : toMinutes(st.to);
    if (from == null) return { ok: false, error: 'rule.step.from must be HH:MM (24-hour)' };
    if (to == null) return { ok: false, error: 'rule.step.to must be HH:MM (24-hour)' };
    if (to <= from) return { ok: false, error: 'rule.step.to must be later than rule.step.from (the time range cannot cross midnight)' };
    out.step = { minutes, from: hhmm(from), to: hhmm(to) };
  } else {
    const tm = toMinutes(r.time);
    if (tm == null) return { ok: false, error: 'rule.time must be HH:MM (24-hour)' };
    out.time = hhmm(tm);
  }
  out.tz = r.tz;
  if (freq === 'weekly') {
    const days = Array.isArray(r.weekdays) ? [...new Set(r.weekdays.map((x) => String(x).toLowerCase().slice(0, 2)))] : [];
    if (days.some((x) => !WEEKDAYS.includes(x))) return { ok: false, error: 'rule.weekdays must use mo tu we th fr sa su' };
    if (!days.length) return { ok: false, error: 'rule.weekdays needs at least one day' };
    out.weekdays = WEEKDAYS.filter((x) => days.includes(x));
  }
  if (freq === 'monthly') {
    const md = r.monthDay === 'last' ? 'last' : Number(r.monthDay);
    if (md !== 'last' && (!Number.isInteger(md) || md < 1 || md > 31)) return { ok: false, error: 'rule.monthDay must be 1-31 or "last"' };
    out.monthDay = md;
  }
  const tooClose = spacingError(out);
  if (tooClose) return { ok: false, error: tooClose };
  const gv = parseDate(r.anchor);
  if (gv && !isRealDate(gv.y, gv.m, gv.d)) return { ok: false, error: notRealDate('rule.anchor', gv.y, gv.m, gv.d) };
  const anchor = gv ? r.anchor : todayLocal;
  if (!parseDate(anchor)) return { ok: false, error: 'rule.anchor must be YYYY-MM-DD' };
  out.anchor = anchor;
  const end = r.end && typeof r.end === 'object' ? r.end : { type: 'never' };
  const et = String(end.type || 'never');
  if (et === 'never') out.end = { type: 'never' };
  else if (et === 'until') {
    const u = parseDate(end.until);
    if (!u) return { ok: false, error: 'rule.end.until must be YYYY-MM-DD' };
    if (!isRealDate(u.y, u.m, u.d)) return { ok: false, error: notRealDate('rule.end.until', u.y, u.m, u.d) };
    out.end = { type: 'until', until: end.until };
  } else if (et === 'count') {
    const c = Number(end.count);
    if (!Number.isInteger(c) || c < 1 || c > 100000) return { ok: false, error: 'rule.end.count must be a whole number of 1 or more' };
    out.end = { type: 'count', count: c };
  } else return { ok: false, error: 'rule.end.type must be never, until or count' };
  return { ok: true, rule: out };
}

function matchesDate(rule, y, m, d, anchor) {
  if (rule.freq === 'daily') {
    const diff = civilDayNumber(y, m, d) - civilDayNumber(anchor.y, anchor.m, anchor.d);
    return diff >= 0 && diff % rule.interval === 0;
  }
  if (rule.freq === 'weekly') {
    if (!rule.weekdays.includes(weekdayKey(y, m, d))) return false;
    if (civilDayNumber(y, m, d) < civilDayNumber(anchor.y, anchor.m, anchor.d)) return false;
    const monday = (yy, mm2, dd) => civilDayNumber(yy, mm2, dd) - dowIndex(yy, mm2, dd);
    const diff = (monday(y, m, d) - monday(anchor.y, anchor.m, anchor.d)) / 7;
    return diff % rule.interval === 0;
  }
  const months = (y - anchor.y) * 12 + (m - anchor.m);
  if (months < 0 || months % rule.interval !== 0) return false;
  const dim = daysInMonth(y, m);
  const want = rule.monthDay === 'last' ? dim : Math.min(rule.monthDay, dim);
  return d === want;
}

function* instantsAfter(rule, afterMs) {
  const anchor = parseDate(rule.anchor);
  const until = rule.end?.type === 'until' ? parseDate(rule.end.until) : null;
  const lastDay = until ? civilDayNumber(until.y, until.m, until.d) : Infinity;
  const slots = daySlots(rule);
  const strict = isSubDaily(rule);
  const start = zonedParts(afterMs, rule.tz);
  let dayNo = civilDayNumber(start.y, start.m, start.d);
  for (let i = 0; i < MAX_SCAN_DAYS && dayNo <= lastDay; i++, dayNo++) {
    const dt = new Date(dayNo * 86400000);
    const y = dt.getUTCFullYear(), m = dt.getUTCMonth() + 1, d = dt.getUTCDate();
    if (!matchesDate(rule, y, m, d, anchor)) continue;
    for (const min of slots) {
      const hh = Math.floor(min / 60), mm = min % 60;
      const t = zonedToUtc({ y, m, d, hh, mm }, rule.tz);
      if (t <= afterMs) continue;
      // Why: Without this a slot in the spring clock gap moves onto or past a later slot, and that run is lost.
      if (strict) { const p = zonedParts(t, rule.tz); if (p.hh !== hh || p.mm !== mm) continue; }
      yield t;
    }
  }
}

export function nextOccurrence(rule, afterMs, { firedCount = 0 } = {}) {
  if (rule.end?.type === 'count' && firedCount >= rule.end.count) return null;
  for (const t of instantsAfter(rule, afterMs)) return t;
  return null;
}

export function countOccurrences(rule, afterMs, untilMs) {
  let count = 0, last = null;
  if (!(untilMs > afterMs)) return { count, last };
  for (const t of instantsAfter(rule, afterMs)) {
    if (t > untilMs) break;
    count++; last = t;
  }
  return { count, last };
}

export function occurrencesBetween(rule, afterMs, untilMs, max = Infinity) {
  const out = [];
  if (!(untilMs > afterMs)) return out;
  for (const t of instantsAfter(rule, afterMs)) {
    if (t >= untilMs || out.length >= max) break;
    out.push(t);
  }
  return out;
}

export function previewOccurrences(rule, afterMs, n = 3, { firedCount = 0 } = {}) {
  const out = [];
  let t = afterMs, fired = firedCount;
  while (out.length < n) {
    const next = nextOccurrence(rule, t, { firedCount: fired });
    if (next == null) break;
    out.push(next); t = next; fired++;
  }
  return out;
}

function listJoin(xs) { return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`; }
function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }

function daysPhrase(rule) {
  const n = rule.interval || 1;
  if (rule.freq === 'daily') return n === 1 ? '' : `every ${n} days`;
  if (rule.freq === 'weekly') {
    const days = rule.weekdays || [];
    if (days.join(',') === 'mo,tu,we,th,fr') return n === 1 ? 'weekdays' : `every ${n} weeks on weekdays`;
    if (days.length === 7) return n === 1 ? '' : `every ${n} weeks`;
    return `${n === 1 ? 'on' : `every ${n} weeks on`} ${listJoin(days.map((d) => WD_LONG[d]))}`;
  }
  const day = rule.monthDay === 'last' ? 'the last day' : `the ${ordinal(rule.monthDay)}`;
  return n === 1 ? `on ${day} of every month` : `on ${day} of every ${n} months`;
}

export function describeRule(rule, { withTz = false } = {}) {
  if (!rule) return '';
  const n = rule.interval || 1;
  let s;
  if (rule.step) {
    const m = rule.step.minutes;
    const parts = [m % 60 ? `Every ${m} minutes` : m === 60 ? 'Every hour' : `Every ${m / 60} hours`];
    if (rule.step.from !== '00:00' || rule.step.to !== '23:59') parts.push(`${rule.step.from}–${rule.step.to}`);
    const days = daysPhrase(rule);
    if (days) parts.push(days);
    s = parts.join(', ');
  } else {
    let head;
    if (rule.freq === 'daily') head = n === 1 ? 'Every day' : `Every ${n} days`;
    else if (rule.freq === 'weekly') {
      const days = rule.weekdays || [];
      const key = days.join(',');
      if (key === 'mo,tu,we,th,fr') head = n === 1 ? 'Every weekday' : `Every ${n} weeks on weekdays`;
      else if (days.length === 7) head = n === 1 ? 'Every day' : `Every ${n} weeks, every day`;
      else head = `${n === 1 ? 'Every' : `Every ${n} weeks on`} ${listJoin(days.map((d) => WD_LONG[d]))}`;
    } else {
      const day = rule.monthDay === 'last' ? 'the last day' : `the ${ordinal(rule.monthDay)}`;
      head = n === 1 ? `Every month on ${day}` : `Every ${n} months on ${day}`;
    }
    s = `${head} at ${Array.isArray(rule.times) ? listJoin(rule.times) : rule.time}`;
  }
  if (rule.end?.type === 'until') s += `, until ${rule.end.until}`;
  if (rule.end?.type === 'count') s += `, ${rule.end.count} time${rule.end.count === 1 ? '' : 's'}`;
  if (withTz) s += ` (${rule.tz})`;
  return s;
}

export function occurrenceStamp(ms, rule, { extra = false } = {}) {
  const p = zonedParts(ms, rule.tz);
  const day = `${p.y}${pad(p.m)}${pad(p.d)}`;
  if (extra) return `${day}-${pad(p.hh)}${pad(p.mm)}${pad(p.ss)}`;
  return isSubDaily(rule) ? `${day}-${pad(p.hh)}${pad(p.mm)}` : day;
}

export function formatInstant(ms, tz, { withYear = false } = {}) {
  const p = zonedParts(ms, tz);
  const wd = WD_SHORT[weekdayKey(p.y, p.m, p.d)];
  return `${wd} ${MONTHS[p.m - 1]} ${p.d}${withYear ? ` ${p.y}` : ''}, ${pad(p.hh)}:${pad(p.mm)}`;
}

export function formatCountdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function takeStep(toks) {
  const UNIT = /^(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/;
  const mins = (n, u) => (u[0] === 'h' ? n * 60 : n);
  const r = /^(\d+)(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/.exec(toks[0]);
  if (r) { toks.shift(); return mins(Number(r[1]), r[2]); }
  if (/^\d+$/.test(toks[0]) && UNIT.test(toks[1] || '')) { const n = Number(toks.shift()); return mins(n, toks.shift()); }
  if (toks[0] === 'hour' || toks[0] === 'hourly') { toks.shift(); return 60; }
  return null;
}

function readDays(tok) {
  if (['day', 'days', 'daily'].includes(tok)) return { freq: 'daily' };
  if (tok === 'weekdays') return { freq: 'weekly', weekdays: ['mo', 'tu', 'we', 'th', 'fr'] };
  if (tok === 'weekends') return { freq: 'weekly', weekdays: ['sa', 'su'] };
  const d = tok.split(',').map((x) => x.trim().slice(0, 2)).filter(Boolean);
  return d.length && d.every((x) => WEEKDAYS.includes(x)) ? { freq: 'weekly', weekdays: d } : null;
}

export function parseEvery(text) {
  const toks = String(text || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (toks[0] === 'every') toks.shift();
  const step = takeStep(toks);
  if (step != null) {
    const rule = { freq: 'daily', interval: 1, step: { minutes: step } };
    for (const tok of toks) {
      const w = /^(\d{1,2}:\d{2})[-–](\d{1,2}:\d{2})$/.exec(tok);
      if (w && rule.step.from == null) {
        if (!TIME_RE.test(w[1]) || !TIME_RE.test(w[2])) return { ok: false, error: `--every: "${tok}" is not a HH:MM-HH:MM time range` };
        rule.step.from = w[1]; rule.step.to = w[2];
        continue;
      }
      const days = rule.freq === 'daily' && !rule.weekdays ? readDays(tok) : null;
      if (!days) return { ok: false, error: `--every: cannot read "${tok}"; try "15m", "2h 09:00-18:00" or "30m 08:00-20:00 weekdays"` };
      Object.assign(rule, days);
    }
    return { ok: true, rule };
  }
  if (toks.length < 2) return { ok: false, error: '--every needs a pattern and a time, e.g. "weekdays 02:00" or "15m 09:00-18:00"' };
  const last = toks.pop();
  const list = last.split(',');
  if (!list.every((x) => TIME_RE.test(x))) return { ok: false, error: `--every: "${last}" is not a HH:MM time (or a list like 09:00,13:00)` };
  const at = list.length === 1 ? { time: last } : { times: list };
  let interval = 1;
  if (/^\d+$/.test(toks[0])) interval = Number(toks.shift());
  if (!toks.length) return { ok: false, error: '--every: missing unit (day, week, month, weekdays, or day names)' };
  const unit = toks.shift();
  const days = (s) => s.split(',').map((x) => x.trim().slice(0, 2)).filter(Boolean);
  if (['day', 'days', 'daily', 'night', 'nightly'].includes(unit) && !toks.length) return { ok: true, rule: { freq: 'daily', interval, ...at } };
  if (unit === 'weekdays' && !toks.length) return { ok: true, rule: { freq: 'weekly', interval, weekdays: ['mo', 'tu', 'we', 'th', 'fr'], ...at } };
  if (unit === 'weekends' && !toks.length) return { ok: true, rule: { freq: 'weekly', interval, weekdays: ['sa', 'su'], ...at } };
  if (['week', 'weeks', 'weekly'].includes(unit)) {
    if (toks.length !== 1) return { ok: false, error: '--every: name the day(s), e.g. "week mon 02:00" or "2 weeks mon,thu 02:00"' };
    const d = days(toks[0]);
    if (!d.length || d.some((x) => !WEEKDAYS.includes(x))) return { ok: false, error: `--every: unknown day in "${toks[0]}"` };
    return { ok: true, rule: { freq: 'weekly', interval, weekdays: d, ...at } };
  }
  if (['month', 'months', 'monthly'].includes(unit)) {
    if (toks.length !== 1) return { ok: false, error: '--every: name the day of the month, e.g. "month 1 02:00" or "month last 02:00"' };
    const md = toks[0] === 'last' ? 'last' : Number(toks[0]);
    if (md !== 'last' && (!Number.isInteger(md) || md < 1 || md > 31)) return { ok: false, error: `--every: "${toks[0]}" is not a day of the month` };
    return { ok: true, rule: { freq: 'monthly', interval, monthDay: md, ...at } };
  }
  if (!toks.length) {
    const d = days(unit);
    if (d.length && d.every((x) => WEEKDAYS.includes(x))) return { ok: true, rule: { freq: 'weekly', interval, weekdays: d, ...at } };
  }
  return { ok: false, error: `--every: cannot read "${text}"; try "day 03:30", "weekdays 02:00", "day 09:00,17:00" or "15m 09:00-18:00"` };
}

function cronValues(field, lo, hi) {
  const set = new Set();
  for (const part of field.split(',')) {
    const r = /^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!r) return null;
    const stepBy = r[2] == null ? 1 : Number(r[2]);
    let a = lo, b = hi;
    if (r[1] !== '*') { [a, b] = r[1].split('-').map(Number); if (b == null) b = r[2] == null ? a : hi; }
    if (stepBy < 1 || a < lo || b > hi || b < a) return null;
    for (let i = a; i <= b; i += stepBy) set.add(i);
  }
  return [...set].sort((x, y) => x - y);
}

export function parseCron(text) {
  const f = String(text || '').trim().split(/\s+/);
  if (f.length !== 5) return { ok: false, error: '--cron needs five fields: minute hour day-of-month month day-of-week' };
  const [min, hour, dom, mon, dow] = f;
  const hint = '; minute and hour may be numbers, lists, ranges or */N; days must be a day-of-week set or one day-of-month; use --every for the rest';
  const mins = cronValues(min, 0, 59), hours = cronValues(hour, 0, 23);
  if (!mins || !hours) return { ok: false, error: `--cron: cannot read the minute or hour field${hint}` };
  if (mon !== '*') return { ok: false, error: `--cron: a month field is not supported${hint}` };
  const slots = hours.flatMap((hh) => mins.map((mm) => hh * 60 + mm));
  let at;
  if (slots.length === 1) at = { time: hhmm(slots[0]) };
  else {
    const gap = slots[1] - slots[0];
    const even = slots.every((x, i) => i === 0 || x - slots[i - 1] === gap);
    const plainLists = !/[*/-]/.test(min + hour);
    if (even && !plainLists) {
      at = { step: { minutes: gap, from: hhmm(slots[0]) } };
      if (!(slots[0] === 0 && slots[slots.length - 1] + gap >= 1440)) at.step.to = hhmm(slots[slots.length - 1]);
      else delete at.step.from;
    } else if (slots.length <= MAX_TIMES) at = { times: slots.map(hhmm) };
    else return { ok: false, error: `--cron: this runs more than ${MAX_TIMES} times a day at uneven times${hint}` };
  }
  if (dom === '*' && dow === '*') return { ok: true, rule: { freq: 'daily', interval: 1, ...at } };
  if (dom === '*') {
    const set = new Set();
    for (const part of dow.split(',')) {
      const r = /^(\d)(?:-(\d))?$/.exec(part);
      if (!r) return { ok: false, error: `--cron: cannot read day-of-week "${dow}"${hint}` };
      const a = +r[1], b = r[2] == null ? a : +r[2];
      if (a > 7 || b > 7 || b < a) return { ok: false, error: `--cron: cannot read day-of-week "${dow}"${hint}` };
      for (let i = a; i <= b; i++) set.add(WEEKDAYS[((i % 7) + 6) % 7]);
    }
    return { ok: true, rule: { freq: 'weekly', interval: 1, weekdays: WEEKDAYS.filter((d) => set.has(d)), ...at } };
  }
  if (dow === '*' && /^\d{1,2}$/.test(dom) && +dom >= 1 && +dom <= 31) return { ok: true, rule: { freq: 'monthly', interval: 1, monthDay: +dom, ...at } };
  return { ok: false, error: `--cron: this pattern cannot be expressed${hint}` };
}

export function parseAt(text, { nowMs, tz }) {
  const s = String(text || '').trim();
  if (!s) return { ok: false, error: '--at needs a time' };
  const rel = /^\+(\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs|d|day|days)$/i.exec(s);
  if (rel) {
    const n = Number(rel[1]); const u = rel[2][0].toLowerCase();
    return { ok: true, ms: nowMs + n * (u === 's' ? 1000 : u === 'm' ? 60000 : u === 'h' ? 3600000 : 86400000) };
  }
  if (/\d{4}-\d{2}-\d{2}T/.test(s) && /([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    const lead = /^(\d{4})-(\d{2})-(\d{2})T/.exec(s);
    if (lead && !isRealDate(+lead[1], +lead[2], +lead[3])) return { ok: false, error: notRealDate('--at', lead[1], +lead[2], +lead[3]) };
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? { ok: true, ms } : { ok: false, error: `--at: cannot read "${s}"` };
  }
  const now = zonedParts(nowMs, tz);
  let r = /^(?:(today|tomorrow)\s+)?(\d{1,2}:\d{2})$/i.exec(s);
  if (r) {
    const tm = TIME_RE.exec(r[2]);
    if (!tm) return { ok: false, error: `--at: "${r[2]}" is not a HH:MM time` };
    const base = civilDayNumber(now.y, now.m, now.d) + (String(r[1] || '').toLowerCase() === 'tomorrow' ? 1 : 0);
    const mk = (dayNo) => {
      const dt = new Date(dayNo * 86400000);
      return zonedToUtc({ y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), hh: +tm[1], mm: +tm[2] }, tz);
    };
    let ms = mk(base);
    if (!r[1] && ms <= nowMs) ms = mk(base + 1);
    return { ok: true, ms };
  }
  r = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (r) {
    if (!isRealDate(+r[1], +r[2], +r[3])) return { ok: false, error: notRealDate('--at', r[1], +r[2], +r[3]) };
    if (+r[4] > 23 || +r[5] > 59) return { ok: false, error: `--at: "${s}" is not a valid time` };
    return { ok: true, ms: zonedToUtc({ y: +r[1], m: +r[2], d: +r[3], hh: +r[4], mm: +r[5] }, tz) };
  }
  return { ok: false, error: `--at: cannot read "${s}"; try "02:00", "tomorrow 02:00", "+90m" or "2026-09-19 02:00"` };
}

export function parseScheduledFor(value) {
  if (typeof value !== 'string' || !value.trim()) return { ok: false, error: 'scheduledFor must be an ISO 8601 string' };
  const s = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    return { ok: false, error: 'scheduledFor must be ISO 8601 with a UTC offset or Z, e.g. 2026-09-19T02:00:00+02:00' };
  }
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const ms = isRealDate(+ymd[1], +ymd[2], +ymd[3]) ? Date.parse(s) : NaN;
  if (!Number.isFinite(ms)) return { ok: false, error: 'scheduledFor is not a valid date' };
  return { ok: true, ms };
}
