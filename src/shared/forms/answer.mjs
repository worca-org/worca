import { validate, resolveAnswerSchema } from './schema.mjs';
import { resolvePath } from './paths.mjs';
import { walkLayout, visibleFields } from './layout.mjs';
import { widgetClass } from './catalog.mjs';
import { isObj } from '../is.mjs';

const clone = (v) => JSON.parse(JSON.stringify(v));
const isMissing = (v) => v === undefined || v === null || v === '';
const ANY_MIME = ['*', '*'].join('/');
const rowsOf = (item, data) => {
  const rows = typeof item.bind === 'string' ? resolvePath(item.bind, { data }) : [];
  return Array.isArray(rows) ? rows.filter(isObj) : [];
};
const idsOf = (item, data) => rowsOf(item, data).map((r) => (Object.hasOwn(r, 'id') ? r.id : undefined))
  .filter((id) => typeof id === 'string' && id !== '');

function inputItems(layout) {
  const out = new Map();
  walkLayout(layout, (raw, eff) => {
    if (eff && widgetClass(eff.widget, eff) === 'input' && typeof eff.field === 'string' && !out.has(eff.field)) out.set(eff.field, eff);
  });
  return out;
}

function settle(layout, values) {
  let cur = values;
  for (;;) {
    const vis = new Set(visibleFields(layout, cur));
    const next = Object.fromEntries(Object.entries(cur).filter(([k]) => vis.has(k)));
    if (Object.keys(next).length === Object.keys(cur).length) return { values: next, visible: vis };
    cur = next;
  }
}

function candidate(item, schema, data, required) {
  if (schema.default !== undefined) return clone(schema.default);
  const need = required || (schema.minItems || 0) > 0;
  if (item.widget === 'rank') return idsOf(item, data);
  if (item.widget === 'review-list') {
    const verdict = schema.items.properties.verdict;
    const first = verdict.default !== undefined ? verdict.default : verdict.enum[0];
    return idsOf(item, data).map((id) => ({ id, verdict: first }));
  }
  if (!need) return undefined;
  if (schema.type === 'array') {
    const pool = (schema.items && schema.items.enum) || idsOf(item, data);
    return pool.slice(0, Math.max(1, schema.minItems || 0));
  }
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (Array.isArray(item.suggest) && item.suggest.length) return item.suggest[0];
  if (item.widget === 'table-select' || item.widget === 'gallery') return idsOf(item, data)[0];
  if (schema.type === 'boolean') return false;
  if (schema.type === 'number' || schema.type === 'integer') return schema.minimum !== undefined ? schema.minimum : 0;
  return undefined;
}

export function autoAnswer(def, data) {
  const schema = resolveAnswerSchema(def.answer, data);
  const required = new Set(schema.required || []);
  const values = {};
  for (const [field, item] of inputItems(def.layout)) {
    const s = isObj(schema.properties) && Object.hasOwn(schema.properties, field) ? schema.properties[field] : null;
    if (!s) continue;
    const v = candidate(item, s, data, required.has(field));
    if (!isMissing(v)) values[field] = v;
  }
  return settle(def.layout, values).values;
}

function stripItem(schema, v) {
  if (schema.type === 'array' && Array.isArray(v) && schema.items) return v.map((x) => stripItem(schema.items, x));
  if (schema.type === 'object' && isObj(v) && isObj(schema.properties)) {
    return Object.fromEntries(Object.entries(v).filter(([k, x]) => Object.hasOwn(schema.properties, k) && !isMissing(x)).map(([k, x]) => [k, stripItem(schema.properties[k], x)]));
  }
  return v;
}

export function collectAnswer(def, resolvedSchema, rawValues) {
  const props = isObj(resolvedSchema) && isObj(resolvedSchema.properties) ? resolvedSchema.properties : {};
  const known = Object.fromEntries(Object.entries(isObj(rawValues) ? rawValues : {})
    .filter(([k, v]) => Object.hasOwn(props, k) && !isMissing(v))
    .map(([k, v]) => [k, stripItem(props[k], clone(v))]));
  const { values, visible } = settle(def.layout, known);
  const required = isObj(resolvedSchema) && Array.isArray(resolvedSchema.required) ? resolvedSchema.required : [];
  const errors = validate({ ...resolvedSchema, required: required.filter((f) => visible.has(f)) }, values).errors;
  for (const [field, item] of inputItems(def.layout)) {
    const v = Object.hasOwn(values, field) ? values[field] : undefined;
    if ((item.widget !== 'rank' && item.widget !== 'review-list') || !Array.isArray(v)) continue;
    const ids = v.map((x) => (isObj(x) ? x.id : x));
    if (new Set(ids).size !== ids.length && !errors.some((e) => e.path === field && e.code === 'unique')) {
      errors.push({ path: field, code: 'unique', message: 'Each item may appear only once.' });
    }
  }
  return { values, errors };
}

export function checkAskData(def, data) {
  const shape = validate(def.data, data);
  if (!shape.ok) return { ok: false, errors: shape.errors.map((e) => ({ ...e, path: e.path ? `data.${e.path}` : 'data' })) };
  const auto = collectAnswer(def, resolveAnswerSchema(def.answer, data), autoAnswer(def, data));
  const errors = auto.errors.map((e) => ({ path: `answer.${e.path}`, code: 'bad-auto',
    message: `unattended runs could not answer "${e.path}" with this data: ${e.message}` }));
  return { ok: errors.length === 0, errors };
}

export function fileRefs(dataSchema, data) {
  const out = [];
  (function walk(schema, v, path) {
    if (!isObj(schema) || v === undefined || v === null) return;
    if (schema.type === 'file') { if (typeof v === 'string') out.push({ path, rel: v, accept: Array.isArray(schema.accept) ? schema.accept : [] }); return; }
    if (schema.type === 'array' && Array.isArray(v)) v.forEach((x, i) => walk(schema.items, x, `${path}[${i}]`));
    if (schema.type === 'object' && isObj(v) && isObj(schema.properties)) {
      for (const [k, s] of Object.entries(schema.properties)) if (Object.hasOwn(v, k)) walk(s, v[k], `${path}.${k}`);
    }
  })(dataSchema, data, 'data');
  return out;
}

export function fileAccepts(dataSchema) {
  const out = new Set();
  (function walk(schema) {
    if (!isObj(schema)) return;
    if (schema.type === 'file') {
      const accept = Array.isArray(schema.accept) && schema.accept.length ? schema.accept : [ANY_MIME];
      for (const a of accept) out.add(a);
      return;
    }
    if (schema.items) walk(schema.items);
    if (isObj(schema.properties)) for (const s of Object.values(schema.properties)) walk(s);
  })(dataSchema);
  return [...out].sort();
}
