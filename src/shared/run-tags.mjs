export const MAX_TAGS = 20;
export const MAX_VALUE_LEN = 64;
export const TAG_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const squash = (s) => String(s).normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

export const keyValueError = (raw) => `"${String(raw).trim()}": a tag is key:value, for example client:acme`;

export function parseTag(raw, { strict = false } = {}) {
  if (typeof raw !== 'string') return { error: 'a tag must be a string' };
  const i = raw.indexOf(':');
  const name = squash(i < 0 ? raw : raw.slice(0, i));
  if (strict && name && (i < 0 || name.includes(' '))) return { error: keyValueError(raw) };
  const key = name.replace(/ /g, '-');
  const value = i < 0 ? '' : squash(raw.slice(i + 1));
  if (!key) return { error: 'a tag needs a name' };
  if (!TAG_KEY_RE.test(key)) return { error: `"${key}": a tag name is letters, digits, ".", "_" or "-" (up to 32)` };
  if (i >= 0 && !value) return { error: `"${key}:" needs a value after the colon` };
  if (value.length > MAX_VALUE_LEN) return { error: `"${key}": a value is at most ${MAX_VALUE_LEN} characters` };
  if (CONTROL_RE.test(value)) return { error: `"${key}": a value cannot hold control characters` };
  return { tag: { key, value } };
}

export const formatTag = ({ key, value }) => (value ? `${key}:${value}` : key);

export function normaliseTags(list, { strict = false, keep = [] } = {}) {
  if (list == null) return { tags: [], errors: [] };
  if (!Array.isArray(list)) return { tags: [], errors: ['tags must be a list of strings'] };
  const kept = strict ? new Set(normaliseTags(keep).tags) : null;
  const byKey = new Map();
  const errors = [];
  for (const raw of list) {
    let r = parseTag(raw, { strict });
    if (r.error && kept) {
      const old = parseTag(raw);
      if (!old.error && kept.has(formatTag(old.tag)) && formatTag(old.tag) === squash(raw)) r = old;
    }
    if (r.error) errors.push(r.error);
    else byKey.set(r.tag.key, r.tag.value);
  }
  if (byKey.size > MAX_TAGS) errors.push(`at most ${MAX_TAGS} tags per run`);
  const tags = [...byKey].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, value]) => formatTag({ key, value }));
  return { tags, errors };
}

export function hasTag(tags, query) {
  const q = parseTag(String(query || ''));
  if (q.error) return false;
  return (tags || []).some((t) => {
    const r = parseTag(t);
    return !r.error && r.tag.key === q.tag.key && (!String(query).includes(':') || r.tag.value === q.tag.value);
  });
}

export function describeTagChange(before, after) {
  const b = new Set(before || []); const a = new Set(after || []);
  const parts = [...a].filter((t) => !b.has(t)).map((t) => `+${t}`)
    .concat([...b].filter((t) => !a.has(t)).map((t) => `−${t}`));
  return parts.join(' ') || 'no change';
}

export function parseTagGroupBy(groupBy) {
  const m = typeof groupBy === 'string' ? /^tag:(.+)$/.exec(groupBy) : null;
  return m && TAG_KEY_RE.test(m[1]) ? m[1] : null;
}
