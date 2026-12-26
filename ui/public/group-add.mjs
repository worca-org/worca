export const RECENT_SHOWN = 3;
const RECENT_KEEP = 8;
const key = (list) => `worca-cc.groups.recent.${list}`;

export function readRecentGroups(storage, list) {
  try {
    const v = JSON.parse(storage?.getItem(key(list)) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}

export function noteRecentGroup(storage, list, id) {
  if (!id) return;
  try { storage?.setItem(key(list), JSON.stringify([id, ...readRecentGroups(storage, list).filter((x) => x !== id)].slice(0, RECENT_KEEP))); }
  catch {}
}

export function addedNotice({ group, titles, noun, skipped = 0, skipWhy = '', undo = null }) {
  const what = titles.length === 1 ? titles[0] : `${titles.length} ${noun}s`;
  return { tone: 'ok', title: `Added to ${group}`, detail: `${what}${skipped ? ` · Skipped ${skipped}: ${skipWhy}` : ''}`,
    action: undo ? { label: 'Undo', run: undo } : null };
}
