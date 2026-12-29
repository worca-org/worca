export const REPLY_PLACEHOLDERS = ['reply', 'disposition', 'title', 'commit'];
export const DISPOSITIONS = ['kept', 'withdrawn', 'fixed'];

export function dispositionLine(disposition, { commit = '' } = {}) {
  if (disposition === 'fixed') return commit ? `**Fixed in \`${commit}\`.** Thanks!` : '**Fixed.** Thanks!';
  return disposition === 'withdrawn' ? "**You're right, I take this back.**" : "**I'd still change this.**";
}
const MAX_BYTES = 8 * 1024;
const MAX_CHARS = 8000;
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;

export function validateReplyTemplate(text) {
  const s = String(text ?? '');
  if (Buffer.byteLength(s) > MAX_BYTES) return { ok: false, error: 'reply.md: larger than 8 KiB' };
  const names = [...s.matchAll(PLACEHOLDER)].map((m) => m[1]);
  const bad = names.find((n) => !REPLY_PLACEHOLDERS.includes(n));
  if (bad !== undefined) return { ok: false, error: `reply.md: unknown placeholder "{{${bad}}}"` };
  if (!names.includes('reply')) return { ok: false, error: 'reply.md: no {{reply}} placeholder' };
  return { ok: true };
}

export function renderReply(text, values) {
  const out = String(text).replace(PLACEHOLDER, (_, n) => String(values[n] ?? ''));
  return out.length > MAX_CHARS ? out.slice(0, MAX_CHARS) : out;
}

export function cleanText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n')
    .replace(/@|<(?=[A-Za-z/!?])|\](?=[([:])|:(?=\/\/)|www(?=\.)|#(?=\d)|GH-(?=\d)|&(?=[#A-Za-z])/gi, '$&\u200b');
}
