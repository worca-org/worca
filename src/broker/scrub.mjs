export const REMOVED = '[removed by worca broker]';

export const KEY_SHAPES = Object.freeze([
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /sk-[A-Za-z0-9_-]*\*{2,}[A-Za-z0-9_-]*/g,
  /sk-(?:proj-|or-v1-|or-)?[A-Za-z0-9_-]{8,}/g,
  /\bgh[opsu]_[A-Za-z0-9]{20,}/g,
  /\bA(?:KIA|SIA)[0-9A-Z]{16}\b/g,
  /\bwbt_[A-Za-z0-9_-]{20,}/g,
]);

const WINDOW = 12;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Why: An upstream error can echo the key it refused, whole, masked or cut
// short: scrub it before it is sent, stored or shown.
export function scrubText(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    const s = String(secret || '');
    if (s.length < 8) continue;
    out = out.split(s).join(REMOVED);
    if (s.length > WINDOW) {
      const parts = new Set();
      for (let i = 0; i + WINDOW <= s.length; i++) parts.add(escapeRe(s.slice(i, i + WINDOW)));
      out = out.replace(new RegExp([...parts].join('|'), 'g'), REMOVED);
    }
  }
  for (const re of KEY_SHAPES) out = out.replace(re, REMOVED);
  return out;
}
