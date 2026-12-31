import { areaName, cleanText } from './merge.mjs';
import { pointLine, smallCount } from './voice.mjs';

export const TEMPLATE_PLACEHOLDERS = ['status', 'title', 'score', 'band', 'areas', 'counts', 'closing', 'dropped', 'liveCheck', 'base', 'head', 'evidence', 'opening', 'signature', 'commit', 'notChecked'];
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

const RAW = ['areas', 'points', 'opening', 'closing', 'evidence', 'notChecked', 'signature'];
const DROPPED = RAW.filter((n) => n !== 'points');
const lineOf = (n) => new RegExp(`^[ \\t]*\\{\\{\\s*${n}\\s*\\}\\}[ \\t]*\\n(?:[ \\t]*\\n)?`, 'gm');
const lastLineOf = (n) => new RegExp(`\\n[ \\t]*\\{\\{\\s*${n}\\s*\\}\\}[ \\t]*$`);

export function renderComment(text, values) {
  const source = DROPPED.filter((n) => String(values[n] ?? '') === '')
    .reduce((s, n) => s.replace(lineOf(n), '').replace(lastLineOf(n), ''), String(text));
  const out = source.replace(PLACEHOLDER, (_, n) => (RAW.includes(n) ? String(values[n] ?? '') : cleanText(values[n] ?? (n === 'score' ? '–' : ''))));
  return out.length > MAX_CHARS ? out.slice(0, MAX_CHARS) : out;
}

export function pointsRoom(text, values) {
  const k = [...String(text).matchAll(PLACEHOLDER)].filter((m) => m[1] === 'points').length;
  return k ? Math.max(0, Math.floor((MAX_CHARS - renderComment(text, { ...values, points: '' }).length) / k)) : Infinity;
}

export function countPhrase(c) {
  return [
    c.critical ? `${c.critical} to pause on` : '',
    c.major ? `${c.major} before we merge` : '',
    c.minor ? smallCount(c.minor, 0) : '',
    c.suggestion ? smallCount(0, c.suggestion) : '',
  ].filter(Boolean).join(', ');
}

export const orderedLenses = (lenses) => {
  const own = Object.keys(lenses).filter((l) => !ORDER.includes(l)).sort();
  return [...ORDER.filter((l) => lenses[l]), ...own].filter((l) => lenses[l].applies);
};

const MAX_POINT_LINES = 20;

export function renderAreas(lenses, points = [], { wording = 'simple' } = {}) {
  const keys = orderedLenses(lenses);
  const rank = (p) => ['critical', 'major', 'minor', 'suggestion'].indexOf(p.severity);
  const under = (l) => points.filter((p) => String(p.lens ?? 'core').split('+')[0].trim().toLowerCase() === l).sort((a, b) => rank(a) - rank(b));
  let room = MAX_POINT_LINES;
  const rows = keys.flatMap((l) => {
    const mine = under(l);
    const mark = mine.some((p) => rank(p) <= 1) ? 'fix' : mine.length ? '!' : 'ok';
    const shown = mine.slice(0, room);
    room -= shown.length;
    return [`- **[${mark}] ${areaName(l)}**`, ...shown.map((p) => `  - ${pointLine(p, { wording })}`)];
  });
  const hidden = keys.reduce((n, l) => n + under(l).length, 0) - (MAX_POINT_LINES - room);
  return [...rows, ...(hidden > 0 ? [`- and ${hidden} more on the lines`] : [])].join('\n');
}
