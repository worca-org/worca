import { helperLabelOf } from '../shared/run-card.mjs';

export const ACTIVITY_MAX = 64;
export const SUB_ACTIVITY_MAX = 16;

const ARROW = '→ ';

export const subLabelOf = helperLabelOf;

export function noteActivity(entry, { executionId, text, desc = '', ts, sub = false, source = '' } = {}) {
  if (!entry || typeof entry !== 'object') return;
  if (typeof executionId !== 'string' || !executionId) return;
  const raw = typeof text === 'string' ? text : '';
  const said = { text: raw.startsWith(ARROW) ? raw.slice(ARROW.length) : raw, desc: typeof desc === 'string' ? desc : '', at: ts ?? null };
  if (!(entry.activity instanceof Map)) entry.activity = new Map();
  const map = entry.activity;
  const had = map.get(executionId) || null;
  if (sub) {
    const label = subLabelOf(source);
    if (!label) return;
    const subs = had && had.subs instanceof Map ? had.subs : new Map();
    subs.delete(label);
    subs.set(label, said);
    while (subs.size > SUB_ACTIVITY_MAX) subs.delete(subs.keys().next().value);
    map.delete(executionId);
    map.set(executionId, { ...(had || { text: '', desc: '', at: null }), subs });
  } else {
    map.delete(executionId);
    map.set(executionId, had && had.subs ? { ...said, subs: had.subs } : said);
  }
  while (map.size > ACTIVITY_MAX) map.delete(map.keys().next().value);
}

export function activityOf(entry) {
  const out = {};
  const map = entry && entry.activity instanceof Map ? entry.activity : null;
  if (!map) return out;
  for (const [id, v] of map) {
    out[id] = { text: v.text, desc: v.desc, at: v.at };
    if (v.subs instanceof Map && v.subs.size) {
      out[id].subs = {};
      for (const [label, s] of v.subs) out[id].subs[label] = { text: s.text, desc: s.desc, at: s.at };
    }
  }
  return out;
}
