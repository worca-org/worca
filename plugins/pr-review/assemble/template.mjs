import { areaName, cleanText } from './merge.mjs';

export const TEMPLATE_PLACEHOLDERS = ['score', 'band', 'areas', 'counts', 'closing', 'dropped', 'liveCheck', 'base', 'head', 'evidence'];
export const RECHECK_PLACEHOLDERS = [...TEMPLATE_PLACEHOLDERS, 'heading', 'points'];
const MAX_BYTES = 16 * 1024;
const MAX_CHARS = 20000;
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;
const ORDER = ['security', 'core', 'tests', 'design'];

export function validateTemplate(text, { name = 'comment.md', placeholders = TEMPLATE_PLACEHOLDERS, required = 'areas' } = {}) {
  const s = String(text ?? '');
  if (Buffer.byteLength(s) > MAX_BYTES) return { ok: false, errors: [`${name}: larger than 16 KiB`] };
  const names = [...s.matchAll(PLACEHOLDER)].map((m) => m[1]);
  const errors = [...new Set(names.filter((n) => !placeholders.includes(n)))].map((n) => `${name}: unknown placeholder "{{${n}}}"`);
  if (!errors.length && !names.includes(required)) errors.push(`${name}: no {{${required}}} placeholder`);
  return errors.length ? { ok: false, errors } : { ok: true };
}

const EVIDENCE_LINE = /^[ \t]*\{\{\s*evidence\s*\}\}[ \t]*\n(?:[ \t]*\n)?/gm;

export function renderComment(text, values) {
  const source = String(values.evidence ?? '') === '' ? String(text).replace(EVIDENCE_LINE, '').replace(/\n[ \t]*\{\{\s*evidence\s*\}\}[ \t]*$/, '') : String(text);
  const out = source.replace(PLACEHOLDER, (_, n) => (n === 'areas' || n === 'points' ? String(values[n] ?? '') : cleanText(values[n] ?? (n === 'score' ? '–' : ''))));
  return out.length > MAX_CHARS ? out.slice(0, MAX_CHARS) : out;
}

export function pointsRoom(text, values) {
  const k = [...String(text).matchAll(PLACEHOLDER)].filter((m) => m[1] === 'points').length;
  return k ? Math.max(0, Math.floor((MAX_CHARS - renderComment(text, { ...values, points: '' }).length) / k)) : Infinity;
}

export function countPhrase(c) {
  const ideas = c.minor + c.suggestion;
  return [
    c.critical ? `${c.critical} to pause on` : '',
    c.major ? `${c.major} before we merge` : '',
    ideas ? `${ideas} idea${ideas === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(', ');
}

export function renderAreas(lenses) {
  const own = Object.keys(lenses).filter((l) => !ORDER.includes(l)).sort();
  return [...ORDER.filter((l) => lenses[l]), ...own].filter((l) => lenses[l].applies).map((l) => {
    const c = lenses[l].counts;
    const mark = c.critical || c.major ? 'fix' : c.minor || c.suggestion ? '!' : 'ok';
    const phrase = countPhrase(c);
    return `- **[${mark}] ${areaName(l)}**${phrase ? ` · ${phrase}` : ''}`;
  }).join('\n');
}
