// src/shared/format.mjs — the words for a cost, a duration, an age, a time of day, a date and a file size, once for the
// app, the chat and the CLI. A surface that shows something else for nothing, or that rounds its own way, says so through
// an option. Pure.

const USD_2DP = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const USD_4DP = new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * A cost for a person: `$12,345.60`. Spend under a cent reads `<$0.01`, so real money never looks free; zero reads `$0.00`.
 * null counts as zero; `empty` is what undefined and NaN read as.
 * `round: 'fixed'` rounds a half cent as `toFixed(2)` does (1.005 is $1.00 there and $1.01 without it).
 */
export function fmtUsd(n, { empty = '', round } = {}) {
  const v = Number(n);
  if (!Number.isFinite(v)) return empty;
  if (v > 0 && v < 0.01) return '<$0.01';
  return `$${USD_2DP.format(round === 'fixed' ? Number(v.toFixed(2)) : v)}`;
}

/** The exact figure behind a rounded cost, for a tooltip: `$0.0012`; '' for no number. */
export function fmtUsd4(n) {
  const v = Number(n);
  return Number.isFinite(v) ? `$${USD_4DP.format(v)}` : '';
}

/** A duration in ms: `40s`, `2m 10s`, `1h 1m`. `empty` for no number or a negative one; `round: 'floor'` counts whole
 *  seconds only, for a clock that is still running. */
export function fmtDuration(ms, { empty = '', round } = {}) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return empty;
  const s = round === 'floor' ? Math.floor(v / 1000) : Math.round(v / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function agoShort(ms, date) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d < 30 ? `${d}d ago` : date();
}

function agoMin(ms, { round, dateAfter }, date) {
  if (round === 'each') {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    return s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
  }
  const m = round === 'floor' ? Math.floor(ms / 60_000) : Math.round(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d < dateAfter ? `${d} d ago` : date();
}

function ageCompact(ms) {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return h < 48 ? 'yesterday' : `${Math.floor(h / 24)}d`;
}

/**
 * How long ago `t` (an ISO string, or epoch ms) was. A time in the future reads as now.
 * - `ago`: `just now`, `5m ago`, `3h ago`, `2d ago`, then the ISO date from 30 days.
 * - `min`: `just now`, `5 min ago`, `3 h ago` up to two days, `2 d ago`; from `dateAfter` days on the date (`May 15`, UTC).
 *   Minutes round to the nearest; `round: 'floor'` counts full minutes only, and `round: 'each'` rounds every unit from the
 *   seconds and counts days from 24 hours on.
 * - `compact`: `now`, `5m`, `3h`, `yesterday`, `4d`.
 * `empty` is what a missing or unreadable time reads as. Without it `ago` gives the text back as it came (`unknown` for
 * none), the other styles ''.
 */
export function relTime(t, { now = Date.now(), style = 'ago', empty, round, dateAfter = Infinity } = {}) {
  const at = typeof t === 'number' ? t : Date.parse(t);
  if (!Number.isFinite(at) || !Number.isFinite(now)) {
    if (empty !== undefined) return empty;
    return style === 'ago' ? String(t || 'unknown') : '';
  }
  const ms = now - at;
  if (style === 'compact') return ageCompact(ms);
  const date = new Date(at);
  if (style === 'min') return agoMin(ms, { round, dateAfter }, () => `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`);
  return agoShort(ms, () => (typeof t === 'string' ? t : date.toISOString()).slice(0, 10));
}

const TIME = { hour: '2-digit', minute: '2-digit' };
const WEEKDAY = { weekday: 'short' };
const YEAR = { year: 'numeric' };
const MONTH_DAY = { month: 'short', day: 'numeric' };
const DAY = { year: 'numeric', month: '2-digit', day: '2-digit' };
const dateFormats = new Map();
/** Kept once made: making a formatter costs some twenty times more than using it, and a list of runs asks for every row. */
function dateFormat(locale, parts, timeZone) {
  const key = [locale, timeZone, ...Object.keys(parts)].join('|');
  if (!dateFormats.has(key)) dateFormats.set(key, new Intl.DateTimeFormat(locale, { ...parts, timeZone }));
  return dateFormats.get(key);
}

/**
 * A time of day on the clock of the person who reads it, 12 or 24 hours by their language: `18:00`, `06:00 PM`. `t`: epoch
 * ms, an ISO string or a Date; '' for a time that is missing or cannot be read.
 * With `now` (epoch ms) a time on another day leads with its weekday, in English as every word of the page: `Fri 03:00`. More
 * than six days off a weekday would read as a nearer one, so its date leads: `Sep 12 14:05`, `Jan 2, 2027 03:00` in another year.
 * `locale` and `timeZone`: the reader's own unless given.
 */
export function clockTime(t, { now, locale, timeZone } = {}) {
  const at = new Date(t ?? NaN).getTime();
  if (!Number.isFinite(at)) return '';
  // Local time is read here and written as if it were UTC: a kept formatter would stay in the zone it was made in, also on
  // a computer that moved to another one since.
  const say = (ms, parts, lang) => (timeZone ? dateFormat(lang, parts, timeZone).format(ms)
    : dateFormat(lang, parts, 'UTC').format(ms - new Date(ms).getTimezoneOffset() * 60_000));
  const time = say(at, TIME, locale);
  if (!Number.isFinite(now)) return time;
  const [day, today] = [at, now].map((ms) => say(ms, DAY, 'en-CA'));
  if (day === today) return time;
  const near = Math.abs(Date.parse(day) - Date.parse(today)) < 6.5 * 86_400_000;
  const date = say(at, YEAR, 'en') === say(now, YEAR, 'en') ? MONTH_DAY : { ...MONTH_DAY, ...YEAR };
  return `${say(at, near ? WEEKDAY : date, 'en')} ${time}`;
}

/** clockTime for a reset or a deadline: its day leads while it is still to come. Once it is over the time stands alone, for a bare
 *  weekday reads as the day to come; a sentence that says it is over tells it with its day (whenLabel, ui/public/runs-list.mjs). */
export const dueTime = (t, now = Date.now()) => clockTime(t, new Date(t ?? NaN).getTime() > now ? { now } : {});

/** `YYYY-MM-DD HH:MM` in local time; '' for a missing or unreadable date. */
export function stamp(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** A file's size: `640 B`, `9 KB`, `2.1 MB`. */
export function sizeLabel(bytes) {
  const v = Number(bytes) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${Math.round(v / 1024)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}
