export const BROKER_TOKEN_RE = /\bwbt_[A-Za-z0-9_-]{20,}/g;
export const REDACTED_TOKEN = 'wbt_[redacted]';

export function redactBrokerTokens(text) {
  if (typeof text !== 'string' || !text.includes('wbt_')) return text;
  return text.replace(BROKER_TOKEN_RE, REDACTED_TOKEN);
}

function mapStrings(value, fn, depth = 0, o = {}) {
  if (typeof value === 'string') return fn(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 32) return o.deepest ? o.deepest(value) : value;
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn, depth + 1, o));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[o.keys ? fn(k) : k] = mapStrings(v, fn, depth + 1, o);
  return out;
}

export function redactDeep(value, depth = 0) {
  return mapStrings(value, redactBrokerTokens, depth);
}

const PEM_ARMOR_RE = /^-----(BEGIN|END) [A-Z0-9 ]+-----$/;

// Why: Output arrives trimmed, one line at a time and JSON-escaped: a secret is hidden only in the forms listed here.
const valueForms = (v) => [v, v.trim(), ...v.split(/\r\n|\r|\n/).map((l) => l.trim()).filter((l) => !PEM_ARMOR_RE.test(l))]
  .flatMap((f) => [f, JSON.stringify(f).slice(1, -1)]);

// Why: Longest first: a short secret that is part of a longer one would leave the rest of the longer one readable.
export function createRedactor(values) {
  const list = [...new Set((Array.isArray(values) ? values : []).filter((v) => typeof v === 'string').flatMap(valueForms)
    .filter((v) => v.length >= 8))].sort((a, b) => b.length - a.length);
  const text = (s) => {
    if (typeof s !== 'string') return s;
    let out = s;
    for (const v of list) if (out.includes(v)) out = out.split(v).join('[redacted]');
    return redactBrokerTokens(out);
  };
  const deepest = (v) => { try { return text(JSON.stringify(v)); } catch { return '[redacted]'; } };
  return { text, deep: (v) => mapStrings(v, text, 0, { keys: true, deepest }) };
}
