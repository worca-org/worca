const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function parseWindow(w) {
  const m = typeof w === 'string' && /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(w);
  return m ? { start: +m[1] * 60 + +m[2], end: +m[3] * 60 + +m[4] } : null;
}

function localClock(now, tz) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz || undefined, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now));
  const get = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
  return { minutes: get('hour') * 60 + get('minute'), seconds: get('second'), ms: now % 1000 };
}

export function inWindow(w, tz, now) {
  const win = parseWindow(w);
  if (!win) return false;
  const { minutes } = localClock(now, tz);
  return win.start < win.end ? minutes >= win.start && minutes < win.end
    : minutes >= win.start || minutes < win.end;
}

export function msUntilWindowStart(w, tz, now) {
  const win = parseWindow(w);
  if (!win) return null;
  const { minutes, seconds, ms } = localClock(now, tz);
  let deltaMin = win.start - minutes;
  if (deltaMin <= 0) deltaMin += 24 * 60;
  return deltaMin * 60_000 - seconds * 1000 - ms;
}

export function nightAnchorMs(config, now, since = null) {
  if (inWindow(config.window, config.timeZone, now)) {
    const windowStart = windowStartMs(config.window, config.timeZone, now);
    return since == null ? windowStart : Math.min(windowStart, since);
  }
  return since ?? now;
}

export function windowStartMs(w, tz, now) {
  return inWindow(w, tz, now) ? now + msUntilWindowStart(w, tz, now) - DAY : null;
}

export function nightState({ config, toggle = 'auto', optIn = false, override = 'auto', now, hereSince = null }) {
  const off = { eligible: false, active: false, graceOn: false, wakeOn: false };
  if (override === 'off') return off;
  if (override === 'on') return { eligible: true, active: true, graceOn: false, wakeOn: false };
  if (toggle === 'off') return off;
  if (toggle === 'on') return { eligible: true, active: true, graceOn: false, wakeOn: false };
  const allowed = config.enabled === true || optIn === true;
  if (!allowed) return off;
  const start = windowStartMs(config.window, config.timeZone, now);
  const away = start != null && !(Number.isFinite(hereSince) && hereSince >= start);
  return { eligible: true, active: away, graceOn: optIn === true && config.graceMinutes != null, wakeOn: true };
}

export function runAllowed({ config, optIn = false, override = 'auto' }) {
  if (override === 'off') return false;
  return override === 'on' || config.enabled === true || optIn === true;
}

export function decideDelayMs({ state, config, openedAt, now }) {
  if (!state.eligible) return null;
  if (state.active) return 0;
  const cands = [];
  if (state.graceOn && config.graceMinutes != null) cands.push(Math.max(0, openedAt + config.graceMinutes * 60_000 - now));
  const w = state.wakeOn ? msUntilWindowStart(config.window, config.timeZone, now) : null;
  if (w != null) cands.push(w);
  return cands.length ? Math.min(...cands) : null;
}
