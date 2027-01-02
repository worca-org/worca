export const AGENT_TEXT_MAX = 32 * 1024;
const LIST_KEYS = ['data', 'items', 'results', 'records', 'entries', 'values', 'content', 'rows'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function keepObject(obj, paths) {
  const groups = new Map();
  for (const path of paths) {
    const i = path.indexOf('.');
    const head = i < 0 ? path : path.slice(0, i);
    if (!groups.has(head)) groups.set(head, []);
    groups.get(head).push(i < 0 ? null : path.slice(i + 1));
  }
  const out = {};
  for (const [head, rests] of groups) {
    if (!Object.hasOwn(obj, head)) continue;
    const v = obj[head];
    if (rests.includes(null)) { out[head] = v; continue; }
    if (Array.isArray(v)) out[head] = v.map((x) => (isObj(x) ? keepObject(x, rests) : x));
    else if (isObj(v)) out[head] = keepObject(v, rests);
  }
  return out;
}

export function unwrapList(value) {
  if (!isObj(value)) return value;
  const lists = LIST_KEYS.filter((k) => Array.isArray(value[k]));
  if (lists.length !== 1) return value;
  const others = Object.keys(value).filter((k) => k !== lists[0]);
  return others.every((k) => !isObj(value[k]) && !Array.isArray(value[k])) ? value[lists[0]] : value;
}

export function applyKeep(value, keep) {
  if (!Array.isArray(keep) || !keep.length) return value;
  const v = unwrapList(value);
  if (Array.isArray(v)) return v.map((x) => (isObj(x) ? keepObject(x, keep) : x));
  return isObj(v) ? keepObject(v, keep) : v;
}

export function capText(text, max = AGENT_TEXT_MAX) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n… [cut: ${s.length - max} more characters; narrow the call or keep fewer fields]`;
}
