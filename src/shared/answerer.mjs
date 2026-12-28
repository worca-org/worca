export const ANSWERER_LEADS = Object.freeze({
  product: 'plain', architect: 'technical', ux: 'plain', qa: 'technical', security: 'technical', devops: 'technical',
});
export const ANSWERER_LEAD_KEYS = Object.freeze(Object.keys(ANSWERER_LEADS));
export const answererLeadKeys = () => [...ANSWERER_LEAD_KEYS];
export const isAnswererLead = (k) => typeof k === 'string' && Object.hasOwn(ANSWERER_LEADS, k);
export const isPlainLead = (lead) => isAnswererLead(lead) && ANSWERER_LEADS[lead] === 'plain';

const words = (text) => String(text).split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));

const SCOPE = String.raw`[A-Za-z][\w-]*:[A-Za-z][\w-]*(?:\/[A-Za-z][\w-]*)*`;
const SCOPE_TOKEN = new RegExp(String.raw`(?<![\w/])${SCOPE}(?![\w/])`, 'g');
const SCOPE_ONLY = new RegExp(`^${SCOPE}$`);
const STARTS_WITH_SCOPE = new RegExp(String.raw`^\s*(?:\x60\s*${SCOPE}\s*\x60|${SCOPE}(?![\w/]))`);

function scopeWords(token) {
  const parts = token.slice(token.indexOf(':') + 1).split('/').map((p) => p.replace(/[_-]+/g, ' ').trim());
  const last = parts.pop();
  return `${parts.length ? `${parts.join(', ')} and ` : ''}${last} access`;
}

export function plainWords(text) {
  return String(text ?? '')
    .replace(/`([^`]*)`/g, (_, code) => (SCOPE_ONLY.test(code.trim()) ? scopeWords(code.trim()) : ' '))
    .replace(SCOPE_TOKEN, scopeWords)
    .replace(/\b\w+(?:_\w+)+\b/g, ' ')
    .replace(/\b[\w.]+\(\)/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function wordsFor(entry, field, lead, { strip = false, n, register } = {}) {
  const own = entry?.[field];
  if (lead ? !isPlainLead(lead) : register !== 'plain') return own;
  const plain = typeof entry?.plain === 'string' && entry.plain.trim() ? entry.plain : null;
  if (!strip) return plain ?? own;
  const source = plain ?? own;
  const stripped = plainWords(source);
  if (words(stripped).length) return STARTS_WITH_SCOPE.test(String(source)) ? stripped[0].toUpperCase() + stripped.slice(1) : stripped;
  return Number.isInteger(n) ? `Option ${n}` : 'This decision';
}
