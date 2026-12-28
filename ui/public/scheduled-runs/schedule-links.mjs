export const SCHEDULE_ROUTE = 'schedules';

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

export function scheduleHref({ ticketId = null, scheduleId = null } = {}) {
  if (scheduleId) return `#${SCHEDULE_ROUTE}/s:${encodeURIComponent(scheduleId)}`;
  if (ticketId) return `#${SCHEDULE_ROUTE}/t:${encodeURIComponent(ticketId)}`;
  return `#${SCHEDULE_ROUTE}`;
}

export function parseScheduleParam(param) {
  const p = String(param ?? '');
  if (!p) return { open: null, done: false, legacy: false };
  if (p === 'activity') return { open: null, done: true, legacy: true };
  const m = /^([ts]):(.+)$/.exec(p);
  if (m) {
    let id = null;
    try { id = decodeURIComponent(m[2]); } catch { id = null; }
    if (id && ID_RE.test(id)) return { open: { kind: m[1] === 't' ? 'ticket' : 'series', id }, done: false, legacy: false };
  }
  return { open: null, done: false, legacy: true };
}
