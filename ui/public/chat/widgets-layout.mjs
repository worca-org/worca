export const WIDGETS_COLUMN_W = 320;
export const WIDGETS_MIN_CONVO = 480;
export const WIDGETS_PHONE_MAX = 760;
export const WIDGETS_KEY = 'worca-cc.chat.widgets';
export const WIDGETS_CLOSED_MAX = 200;

export function widgetsMode({ count, thread, pageW, chatsW = 0, winW, dock = false, closed = false }) {
  if (!(count > 0) || !thread) return 'none';
  if (winW <= WIDGETS_PHONE_MAX || dock || closed) return 'chip';
  return pageW - chatsW - WIDGETS_COLUMN_W >= WIDGETS_MIN_CONVO ? 'column' : 'chip';
}

const memory = new WeakMap();
const NO_STORAGE = {};
const memKey = (storage) => (storage && typeof storage === 'object' ? storage : NO_STORAGE);

function parseClosed(raw) {
  if (typeof raw !== 'string' || !raw) return [];
  let v;
  try { v = JSON.parse(raw); } catch { return []; }
  const list = v && typeof v === 'object' && Array.isArray(v.closed) ? v.closed : [];
  return list.filter((id) => typeof id === 'string' && id).slice(-WIDGETS_CLOSED_MAX);
}

export function readClosed(storage) {
  const key = memKey(storage);
  if (memory.has(key)) return [...memory.get(key)];
  try {
    return parseClosed(storage.getItem(WIDGETS_KEY));
  } catch {
    return [];
  }
}

export function setClosed(storage, threadId, closed) {
  const list = readClosed(storage).filter((id) => id !== threadId);
  if (closed && typeof threadId === 'string' && threadId) list.push(threadId);
  const next = list.slice(-WIDGETS_CLOSED_MAX);
  const key = memKey(storage);
  if (!memory.has(key)) {
    try {
      storage.setItem(WIDGETS_KEY, JSON.stringify({ v: 1, closed: next }));
      return next;
    } catch {}
  }
  memory.set(key, next);
  return next;
}
