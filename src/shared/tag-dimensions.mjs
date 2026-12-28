import { parseTag, formatTag, normaliseTags, TAG_KEY_RE } from './run-tags.mjs';
import { andList } from './text.mjs';

export const MAX_DIMENSIONS = 10;
export const MAX_DIMENSION_VALUES = 50;
export const LABEL_MAX = 40;

const clean = (s) => String(s ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

export function normaliseDimension(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'a tag dimension is { key, label, values?, required?, default? }' };
  const key = clean(raw.key).toLowerCase().replace(/ /g, '-');
  if (!TAG_KEY_RE.test(key)) return { error: `"${key}": a tag name is letters, digits, ".", "_" or "-" (up to 32)` };
  const label = clean(raw.label);
  if (!label || label.length > LABEL_MAX) return { error: `${key}: a label is 1 to ${LABEL_MAX} characters` };
  if (raw.values != null && !Array.isArray(raw.values)) return { error: `${key}: values must be a list` };
  const values = [];
  for (const v of raw.values || []) {
    if (typeof v !== 'string' || !v.trim()) continue;
    const r = parseTag(`${key}:${v}`);
    if (r.error) return { error: `${key}: ${r.error}` };
    if (!values.includes(r.tag.value)) values.push(r.tag.value);
  }
  if (values.length > MAX_DIMENSION_VALUES) return { error: `${key}: at most ${MAX_DIMENSION_VALUES} values` };
  if (raw.required != null && typeof raw.required !== 'boolean') return { error: `${key}: required must be true or false` };
  let def = '';
  if (raw.default != null && raw.default !== '') {
    if (typeof raw.default !== 'string') return { error: `${key}: the default must be text` };
    if (raw.default.trim()) {
      const r = parseTag(`${key}:${raw.default}`);
      if (r.error) return { error: `${key}: ${r.error}` };
      if (values.length && !values.includes(r.tag.value)) return { error: `${key}: the default must be one of its values` };
      def = r.tag.value;
    }
  }
  return { dim: { key, label, values, required: raw.required === true, ...(def ? { default: def } : {}) } };
}

export function normaliseDimensions(list) {
  if (list == null) return { dims: [], errors: [] };
  if (!Array.isArray(list)) return { dims: [], errors: ['tag dimensions must be a list'] };
  const dims = []; const errors = [];
  for (const raw of list) {
    const { dim, error } = normaliseDimension(raw);
    if (error) { errors.push(error); continue; }
    if (dims.some((d) => d.key === dim.key)) { errors.push(`${dim.key}: listed twice`); continue; }
    if (dims.length >= MAX_DIMENSIONS) { errors.push(`at most ${MAX_DIMENSIONS} tag dimensions`); break; }
    dims.push(dim);
  }
  return { dims, errors };
}

const tagOf = (t) => { const r = parseTag(t); return r.error ? null : r.tag; };

const valueOf = (tags, key) => {
  let v = null;
  for (const t of tags || []) { const g = tagOf(t); if (g && g.key === key && g.value) v = g.value; }
  return v;
};
const allowed = (d, v) => !!v && (!d.values?.length || d.values.includes(v));

export function prefillTags(dims, tags, { projectDefaults = [], lastUsed = [] } = {}) {
  const add = [];
  for (const d of dims || []) {
    if (valueOf(tags, d.key)) continue;
    const v = [valueOf(projectDefaults, d.key), d.default || null, d.required ? valueOf(lastUsed, d.key) : null].find((x) => allowed(d, x));
    if (v) add.push(formatTag({ key: d.key, value: v }));
  }
  return normaliseTags([...(tags || []), ...add]).tags;
}

export function tagProblems(dims, tags) {
  const missing = []; const outside = [];
  for (const d of dims || []) {
    const v = valueOf(tags, d.key);
    if (v && d.values?.length && !d.values.includes(v)) outside.push({ dim: d, value: v });
    else if (!v && d.required) missing.push(d);
  }
  return { missing, outside };
}

export function tagsProblemText(dims, tags) {
  const { missing, outside } = tagProblems(dims, tags);
  if (missing.length) return `Add ${andList(missing.map((d) => d.label))} to start`;
  if (outside.length) { const { dim, value } = outside[0]; return `${dim.label} "${value}" is not one of its values (${dim.values.join(', ')})`; }
  return null;
}

export function keyFromLabel(label) {
  const k = clean(label).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 32).replace(/-+$/, '');
  return TAG_KEY_RE.test(k) ? k : '';
}

export function missingRequired(dims, tags) {
  const have = new Set((tags || []).map(tagOf).filter(Boolean).map((t) => t.key));
  return (dims || []).filter((d) => d.required && !have.has(d.key));
}

export function splitByDimensions(tags, dims) {
  const keys = new Set((dims || []).map((d) => d.key));
  const slots = {}; const rest = [];
  for (const t of tags || []) {
    const tag = tagOf(t);
    if (tag && tag.value && keys.has(tag.key)) slots[tag.key] = tag.value; else rest.push(t);
  }
  return { slots, rest };
}

export function mergeDimensions(lists) {
  const out = [];
  for (const list of lists || []) for (const d of list || []) if (!out.some((x) => x.key === d.key)) out.push(d);
  return out;
}

export const dimensionLabel = (dims, key) => (dims || []).find((d) => d.key === key)?.label ?? null;

export function tagGroupOptions(dims, keysInUse) {
  const configured = (dims || []).map((d) => ({ value: `tag:${d.key}`, text: `Group by ${d.label}` }));
  const known = new Set((dims || []).map((d) => d.key));
  return configured.concat((keysInUse || []).filter((k) => !known.has(k)).map((k) => ({ value: `tag:${k}`, text: `Group by cost tag: ${k}` })));
}
