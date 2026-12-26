import { promptFields, projectForm } from '../shared/forms/project.mjs';

export const PROMPT_PROJECTION_MAX = 2000;
export const CHAT_PROJECTION_MAX = 1400;

function valueText(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) {
    const rows = v.some((x) => x && typeof x === 'object' && !Array.isArray(x));
    return v.map(valueText).join(rows ? '; ' : ', ');
  }
  if (typeof v === 'object') {
    const id = v.id === undefined || v.id === null ? '' : String(v.id);
    const verdict = v.verdict === undefined || v.verdict === null ? '' : String(v.verdict);
    const note = v.note !== undefined && v.note !== null && String(v.note).trim()
      ? ` (${String(v.note).trim()})` : '';
    return `${id}${id && verdict ? ': ' : ''}${verdict}${note}`;
  }
  return String(v);
}

export function askProgress(ask) {
  if (!ask || typeof ask !== 'object' || ask.kind !== 'form') return null;
  let projection = '';
  try { projection = projectForm(ask, { maxChars: PROMPT_PROJECTION_MAX }); } catch { projection = String(ask.title || ask.form || ''); }
  return { projection, values: askValuesText(ask) };
}

export function askValuesText(ask) {
  const values = ask && typeof ask === 'object' && ask.values && typeof ask.values === 'object'
    ? ask.values : null;
  if (!values) return '';
  let fields = [];
  try { fields = promptFields(ask); } catch { fields = []; }
  const labels = new Map(fields.map((f) => [f.field, f.label || f.field]));
  const ordered = fields.map((f) => f.field).filter((k) => Object.hasOwn(values, k));
  const rest = Object.keys(values).filter((k) => !labels.has(k));
  const keys = [...ordered, ...rest];
  if (!keys.length) return '';
  return keys.map((k) => `${labels.get(k) || k}: ${valueText(values[k])}`).join('\n');
}
