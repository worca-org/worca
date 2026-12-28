export function groupCommentThreads(list) {
  const rows = Array.isArray(list) ? list : [];
  const threads = [];
  const byRoot = new Map();
  for (const c of rows) {
    if (c.parentId) continue;
    const t = { root: c, replies: [] };
    threads.push(t);
    byRoot.set(c.id, t);
  }
  const strays = [];
  for (const c of rows) {
    if (!c.parentId) continue;
    const t = byRoot.get(c.parentId);
    if (t) t.replies.push(c); else strays.push(c);
  }
  for (const c of strays) threads.push({ root: c, replies: [] });
  return threads;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function commentWhen(iso, now = Date.now()) {
  const t = new Date(iso ?? NaN).getTime();
  if (Number.isNaN(t)) return '';
  const diff = Math.max(0, now - t);
  if (diff < MIN) return 'just now';
  if (diff < HOUR) return `${Math.floor(diff / MIN)}m ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h ago`;
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)}d ago`;
  const d = new Date(t);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}
