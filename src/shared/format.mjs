const USD_2DP = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const USD_4DP = new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');

export function fmtUsd(n, { empty = '', round } = {}) {
  const v = Number(n);
  if (!Number.isFinite(v)) return empty;
  if (v > 0 && v < 0.01) return '<$0.01';
  return `$${USD_2DP.format(round === 'fixed' ? Number(v.toFixed(2)) : v)}`;
}

export function fmtUsd4(n) {
  const v = Number(n);
  return Number.isFinite(v) ? `$${USD_4DP.format(v)}` : '';
}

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
function dateFormat(locale, parts, timeZone) {
  const key = [locale, timeZone, ...Object.keys(parts)].join('|');
  if (!dateFormats.has(key)) dateFormats.set(key, new Intl.DateTimeFormat(locale, { ...parts, timeZone }));
  return dateFormats.get(key);
}

function say(ms, parts, lang, timeZone) {
  return timeZone ? dateFormat(lang, parts, timeZone).format(ms)
    : dateFormat(lang, parts, 'UTC').format(ms - new Date(ms).getTimezoneOffset() * 60_000);
}

export function clockTime(t, { now, locale, timeZone } = {}) {
  const at = new Date(t ?? NaN).getTime();
  if (!Number.isFinite(at)) return '';
  const time = say(at, TIME, locale, timeZone);
  if (!Number.isFinite(now)) return time;
  const [day, today] = [at, now].map((ms) => say(ms, DAY, 'en-CA', timeZone));
  if (day === today) return time;
  const near = Math.abs(Date.parse(day) - Date.parse(today)) < 6.5 * 86_400_000;
  const date = say(at, YEAR, 'en', timeZone) === say(now, YEAR, 'en', timeZone) ? MONTH_DAY : { ...MONTH_DAY, ...YEAR };
  return `${say(at, near ? WEEKDAY : date, 'en', timeZone)} ${time}`;
}

export function messageTime(t, { now = Date.now(), locale, timeZone } = {}) {
  const at = typeof t === 'number' ? t : Date.parse(t ?? '');
  if (!Number.isFinite(at) || !Number.isFinite(now)) return '';
  const ms = now - at;
  if (ms < 60_000) return 'just now';
  const ago = () => {
    const m = Math.floor(ms / 60_000);
    return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
  };
  if (ms < 6 * 3_600_000) return ago();
  const [then, today] = [at, now].map((x) => say(x, DAY, 'en-CA', timeZone).split('-').map(Number));
  const days = Math.round((Date.UTC(...today.map((v, i) => (i === 1 ? v - 1 : v))) - Date.UTC(...then.map((v, i) => (i === 1 ? v - 1 : v)))) / 86_400_000);
  if (days <= 0) return ago();
  const date = say(at, YEAR, 'en', timeZone) === say(now, YEAR, 'en', timeZone) ? MONTH_DAY : { ...MONTH_DAY, ...YEAR };
  const when = `${say(at, date, 'en', timeZone)}, ${say(at, TIME, locale, timeZone)}`;
  return days === 1 ? `Yesterday · ${when}` : `${days} days ago · ${when}`;
}

export const dueTime = (t, now = Date.now()) => clockTime(t, new Date(t ?? NaN).getTime() > now ? { now } : {});

export function stamp(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function sizeLabel(bytes) {
  const v = Number(bytes) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${Math.round(v / 1024)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}
