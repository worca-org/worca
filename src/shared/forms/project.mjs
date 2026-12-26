import { resolvePath } from './paths.mjs';
import { walkLayout, whenOk } from './layout.mjs';
import { widgetClass } from './catalog.mjs';
import { isObj } from '../is.mjs';

const MAX_TABLE_ROWS = 10;
const REPLY_HINT_FIELDS = 3;
const ROW_WIDGETS = new Set(['rank', 'table-select', 'gallery', 'review-list']);
const TRUE_WORDS = new Set(['y', 'yes', 'true', 'on', '1']);
const FALSE_WORDS = new Set(['n', 'no', 'false', 'off', '0']);

const rowsOf = (path, data) => {
  const rows = typeof path === 'string' ? resolvePath(path, { data }) : [];
  return Array.isArray(rows) ? rows.filter(isObj) : [];
};
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const own = (r, k) => (isObj(r) && typeof k === 'string' && Object.hasOwn(r, k) ? r[k] : undefined);
const text = (v) => (isScalar(v) ? String(v) : '');
const prose = (v) => text(v) || (v !== null && typeof v === 'object' ? JSON.stringify(v) : '');
const tail = (r, k) => (text(own(r, k)) === '' ? '' : `: ${text(own(r, k))}`);
const idOf = (r) => { const id = own(r, 'id'); return typeof id === 'string' && id !== '' ? id : null; };
const rowLabel = (item, r) => [own(r, item.titleKey || 'title'), own(r, item.captionKey || 'caption'), own(r, 'name'), own(r, 'label'), own(r, 'id')]
  .map(text).find((s) => s !== '') || '';
const rowLine = (item, r) => (idOf(r) === null ? `- ${rowLabel(item, r)}` : `- ${idOf(r)}: ${rowLabel(item, r)}`);
const choices = (item, data) => rowsOf(item.bind, data).filter((r) => idOf(r) !== null);
const TEXT_WIDGETS = new Set(['markdown', 'code', 'diff', 'table', 'json']);
const BODY_CHARS = 160;
const oneLine = (s) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > BODY_CHARS ? `${t.slice(0, BODY_CHARS - 1)}…` : t; };
const labelOf = (item, v) => (isObj(item.labels) && typeof item.labels[v] === 'string' ? item.labels[v] : String(v));
const size = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((bytes || 0) / 1024))} KB`);

function optionsOf(item, schema, data) {
  if (Array.isArray(item.suggest)) return item.suggest.map((s) => ({ value: s, label: s }));
  if (isObj(item.options)) {
    return rowsOf(item.options.from, data).map((r) => ({ value: own(r, item.options.value || 'id'), label: text(own(r, item.options.label || 'label')) }))
      .filter((o) => isScalar(o.value) && o.value !== '').map((o) => ({ value: o.value, label: o.label || String(o.value) }));
  }
  if (ROW_WIDGETS.has(item.widget)) return choices(item, data).map((r) => ({ value: idOf(r), label: rowLabel(item, r) }));
  const en = schema.enum || (schema.items && schema.items.enum) || [];
  return en.map((v) => ({ value: v, label: labelOf(item, v) }));
}

function itemFieldsOf(item, schema) {
  const p = schema.items.properties;
  const verdict = { field: 'verdict', label: 'Verdict', widget: 'select', type: 'string', schema: p.verdict,
    options: p.verdict.enum.map((v) => ({ value: v, label: labelOf(item, v) })),
    default: p.verdict.default !== undefined ? p.verdict.default : p.verdict.enum[0], required: true };
  if (!p.note) return [verdict];
  return [verdict, { field: 'note', label: 'Note', widget: 'text', type: 'string', schema: p.note, options: [], default: undefined, required: false }];
}

export function promptFields(ask) {
  const props = (ask.answerSchema && ask.answerSchema.properties) || {};
  const required = new Set((ask.answerSchema && ask.answerSchema.required) || []);
  const out = [];
  walkLayout(ask.layout, (raw, eff) => {
    if (!eff || widgetClass(eff.widget, eff) !== 'input' || typeof eff.field !== 'string' || !Object.hasOwn(props, eff.field) || out.some((f) => f.field === eff.field)) return;
    const s = props[eff.field];
    const review = eff.widget === 'review-list';
    out.push({
      field: eff.field, label: String(eff.label || s.title || eff.field), widget: eff.widget, type: s.type, schema: s,
      options: optionsOf(eff, s, ask.data),
      items: ROW_WIDGETS.has(eff.widget) ? choices(eff, ask.data).map((r) => ({ id: idOf(r), label: rowLabel(eff, r) })) : null,
      itemFields: review ? itemFieldsOf(eff, s) : null,
      verdicts: review ? s.items.properties.verdict.enum.slice() : [],
      free: Array.isArray(eff.suggest),
      default: s.default, required: required.has(eff.field), when: eff.when || null,
      help: text(eff.help),
    });
  });
  return out;
}

const shownAs = (f, v) => { const o = f && f.options.find((x) => x.value === v); return o ? o.label : v; };

function whenText(when, fields) {
  const field = (k) => fields.find((x) => x.field === k);
  return Object.entries(when).map(([k, v]) => `${k}=${(Array.isArray(v) ? v : [v]).map((x) => String(shownAs(field(k), x))).join('/')}`).join(', ');
}

function describe(f, fields, { gated = true } = {}) {
  const bits = [];
  if (f.widget === 'rank') bits.push(`order of: ${f.options.map((o) => o.value).join(', ')}`);
  else if (f.widget === 'review-list') bits.push(`per item ${f.itemFields[0].options.map((o) => o.label).join('/')} for: ${f.options.map((o) => o.value).join(', ')}`);
  else if (f.options.length) bits.push(`${f.type === 'array' ? 'any of' : 'one of'}${f.free ? ' (or your own text)' : ''}: ${f.options.map((o, i) => `${i + 1}) ${o.label}`).join('  ')}`);
  else {
    const s = f.schema;
    const range = s.minimum !== undefined && s.maximum !== undefined ? ` ${s.minimum}–${s.maximum}` : s.minimum !== undefined ? ` ≥ ${s.minimum}` : '';
    bits.push(`${f.type === 'boolean' ? 'yes/no' : f.type}${range}${s.format ? ` (${s.format})` : ''}${s.pattern ? ` /${s.pattern}/` : ''}`);
  }
  if (f.default !== undefined) bits.push(`default ${JSON.stringify(Array.isArray(f.default) ? f.default.map((v) => shownAs(f, v)) : shownAs(f, f.default))}`);
  if (!f.required) bits.push('optional');
  if (f.when && gated) bits.push(`only when ${whenText(f.when, fields)}`);
  return bits.join(' · ');
}

export function projectForm(ask, { ref, maxChars = 0 } = {}) {
  const { fields, blocks } = formBlocks(ask);
  if (typeof ref === 'string' && ref !== '') {
    const hint = fields.filter((f) => !f.when).slice(0, REPLY_HINT_FIELDS).map((f) => `${f.field}=${f.type === 'array' ? '<a,b>' : '<value>'}`);
    blocks.push({ keep: true, lines: ['', `Reply: /answer ${ref} ${hint.join(' | ')}`.trimEnd()] });
  }
  if (!(maxChars > 0) || render(blocks).length <= maxChars) return render(blocks);
  const kept = blocks.slice();
  let marker = -1;
  while (render(kept).length > maxChars) {
    const last = kept.findLastIndex((b) => !b.keep);
    if (last < 0) break;
    if (marker >= 0) kept.splice(marker, 1);
    kept[last] = { keep: true, lines: ['…'] };
    marker = last;
  }
  return render(kept);
}

export function unfoldForm(ask) {
  const shown = new Set();
  return (values, field) => {
    const { blocks } = formBlocks(ask, isObj(values) ? values : {});
    const at = blocks.find((b) => b.field !== undefined && b.field === field);
    if (field !== undefined && !at) return [];
    const fresh = blocks.filter((b) => !shown.has(b.key) && (!at || b.item <= at.item));
    for (const b of fresh) shown.add(b.key);
    const lines = render(fresh).split('\n');
    return lines.every((l) => l === '') ? [] : lines;
  };
}

const render = (bs) => bs.flatMap((b) => b.lines).join('\n').replace(/\n{3,}/g, '\n\n');
const HELP_CHARS = 200;
export const shortHelp = (f) => (f && typeof f.help === 'string' && f.help.trim() !== '' && f.help.length <= HELP_CHARS ? oneLine(f.help) : '');

function formBlocks(ask, values) {
  const data = ask.data;
  const fileLine = (rel) => {
    const f = (ask.files || []).find((x) => x.rel === rel);
    return f ? `${rel} (${f.mime}, ${size(f.bytes)})` : String(rel);
  };
  const fields = promptFields(ask);
  const blocks = [{ key: 'title', item: -1, keep: true, lines: [`${ask.title}${ask.agent ? ` (${ask.agent})` : ''}`, ''] }];
  let item = -1;
  const add = (keep, lines, field) => blocks.push({ key: `${item}.${blocks.length}`, item, field, keep, lines });
  const show = (...lines) => add(false, lines);
  walkLayout(ask.layout, (raw, eff, parents) => {
    item += 1;
    if (!eff) return;
    if (values && ![...parents, eff].every((x) => whenOk(x.when, values))) return;
    const w = eff.widget;
    const v = typeof eff.bind === 'string' ? resolvePath(eff.bind, { data }) : undefined;
    const fileOr = (rel) => (text(rel) === '' ? '—' : fileLine(text(rel)));
    const isFile = typeof eff.bind === 'string' && Array.isArray(ask.fileRefs) && ask.fileRefs.some((r) => isObj(r) && r.path === eff.bind);
    if (TEXT_WIDGETS.has(w) && isFile) {
      if (text(v) !== '') show(`[${w}] ${fileLine(text(v))}`);
    } else if (w === 'markdown') {
      if (prose(v) !== '') show(prose(v), '');
    } else if (w === 'callout') {
      const said = [text(eff.title), text(v) || text(eff.text)].filter((s) => s !== '').join(' ');
      if (said !== '') show(said, '');
    } else if (w === 'image' || w === 'pdf' || w === 'media') {
      if (text(v) !== '') show(`[${w}] ${fileLine(text(v))}`);
    } else if (w === 'compare') {
      const before = resolvePath(eff.before, { data });
      const after = resolvePath(eff.after, { data });
      if (text(before) !== '' || text(after) !== '') show(`[compare] ${fileOr(before)}  ->  ${fileOr(after)}`);
    } else if (w === 'gallery') {
      show(...rowsOf(eff.bind, data).map((r) => `[image] ${idOf(r) === null ? '' : `${idOf(r)}: `}${fileOr(own(r, eff.fileKey || 'file'))}${tail(r, eff.captionKey || 'caption')}`));
    } else if (w === 'file-list') {
      show(...rowsOf(eff.bind, data).map((r) => `[file] ${fileOr(own(r, eff.fileKey || 'file'))}${tail(r, eff.noteKey || 'note')}`));
    } else if (w === 'code' || w === 'diff') {
      if (prose(v) !== '') show(`[${w}] ${text(eff.name)}`.trim(), prose(v), '');
    } else if (w === 'json') {
      if (v !== undefined && v !== null) show(`[json] ${JSON.stringify(v)}`);
    } else if (w === 'table' || w === 'table-select') {
      const cols = (Array.isArray(eff.columns) ? eff.columns : []).filter((c) => isObj(c) && typeof c.key === 'string');
      const rows = rowsOf(eff.bind, data);
      if (cols.length) {
        show(cols.map((c) => c.label || c.key).join(' | '),
          ...rows.slice(0, MAX_TABLE_ROWS).map((r) => cols.map((c) => `${prose(own(r, c.key)) || '—'}${text(own(r, c.key)) === '' ? '' : text(c.unit)}`).join(' | ')),
          ...(rows.length > MAX_TABLE_ROWS ? [`… ${rows.length - MAX_TABLE_ROWS} more rows`] : []));
      }
    } else if (w === 'review-list') {
      show(...rowsOf(eff.bind, data).map((r) => `${rowLine(eff, r)}${text(own(r, eff.bodyKey || 'body')) ? `: ${oneLine(text(own(r, eff.bodyKey || 'body')))}` : ''}`));
    } else if (w === 'rank') {
      show(...rowsOf(eff.bind, data).map((r) => rowLine(eff, r)));
    }
    const at = fields.findIndex((f) => f.field === eff.field);
    if (at >= 0 && widgetClass(w, eff) === 'input') {
      const f = fields[at];
      add(true, [`${at + 1}. ${f.label} {${f.field}}`, ...(shortHelp(f) ? [`   ${shortHelp(f)}`] : []), `   ${describe(f, fields, { gated: !values })}`], f.field);
    }
  });
  return { fields, blocks };
}

function splitOn(text, sep) {
  const parts = [''];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\' && i + 1 < text.length) { parts[parts.length - 1] += text[i] + text[i + 1]; i += 1; } else if (text[i] === sep) parts.push('');
    else parts[parts.length - 1] += text[i];
  }
  return parts;
}
const unescapeToken = (s) => s.replace(/\\([|,=:\\])/g, '$1').trim();
const hasUnescaped = (text, ch) => splitOn(text, ch).length > 1;

function pick(f, t) {
  const low = t.toLowerCase();
  const exact = f.options.find((o) => String(o.value) === t);
  if (exact && typeof exact.value !== 'string') return { ok: true, value: exact.value };
  const shown = f.options.find((o) => o.label === t);
  if (shown) return { ok: true, value: shown.value };
  const nth = /^\d+$/.test(t) ? f.options[Number(t) - 1] : undefined;
  if (exact && nth && nth !== exact) {
    return { ok: false, code: 'enum', message: `"${t}" is both option ${t} ("${nth.label}") and the id of "${exact.label}": type the label of the one you mean` };
  }
  if (exact) return { ok: true, value: exact.value };
  if (nth) return { ok: true, value: nth.value };
  const loose = f.options.find((o) => String(o.value).toLowerCase() === low || o.label.toLowerCase() === low);
  if (loose) return { ok: true, value: loose.value };
  if (f.free && t !== '') return { ok: true, value: t };
  return { ok: false, code: 'enum', message: `"${t}" is not one of: ${f.options.map((o) => o.value).join(', ')}` };
}

export function coerceInput(f, text) {
  const raw = String(text === undefined || text === null ? '' : text).replace(/\r$/, '');
  if (raw.trim() === '') return { ok: true, value: undefined };
  if (f.widget === 'review-list') {
    const value = [];
    for (const part of splitOn(raw, ',')) {
      if (part.trim() === '') continue;
      const [id, verdict = '', ...note] = splitOn(part, ':').map(unescapeToken);
      if (!f.options.some((o) => o.value === id)) return { ok: false, code: 'enum', message: `"${id}" is not an item` };
      const v = pick(f.itemFields[0], verdict);
      if (!v.ok) return v;
      value.push(note.join(':') ? { id, verdict: v.value, note: note.join(':') } : { id, verdict: v.value });
    }
    const given = new Set(value.map((x) => x.id));
    for (const o of f.options) if (!given.has(o.value)) value.push({ id: o.value, verdict: f.itemFields[0].default });
    return { ok: true, value };
  }
  if (f.type === 'array') {
    const value = [];
    for (const part of splitOn(raw, ',')) {
      if (part.trim() === '') continue;
      const p = f.options.length ? pick(f, unescapeToken(part)) : { ok: true, value: unescapeToken(part) };
      if (!p.ok) return p;
      value.push(p.value);
    }
    if (f.widget === 'rank') for (const o of f.options) if (!value.includes(o.value)) value.push(o.value);
    return { ok: true, value };
  }
  if (f.type === 'boolean') {
    const t = raw.trim().toLowerCase();
    if (TRUE_WORDS.has(t)) return { ok: true, value: true };
    if (FALSE_WORDS.has(t)) return { ok: true, value: false };
    return { ok: false, code: 'type', message: 'answer yes or no' };
  }
  if (f.options.length) return pick(f, unescapeToken(raw));
  if (f.type === 'number' || f.type === 'integer') {
    const n = Number(raw.trim());
    return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, code: 'type', message: `"${raw.trim()}" is not a number` };
  }
  return { ok: true, value: unescapeToken(raw) };
}

export function parseAnswerLine(text, ask, { bareField } = {}) {
  const fields = promptFields(ask);
  const values = {};
  const errors = [];
  const line = String(text || '').trim();
  if (line === '') return { values, errors };
  const bare = fields.find((f) => f.field === bareField) || (fields.length === 1 ? fields[0] : null);
  const put = (f, rawValue) => {
    if (Object.prototype.hasOwnProperty.call(values, f.field)) { errors.push({ path: f.field, code: 'duplicate-field', message: `"${f.field}" is given twice` }); return; }
    const r = coerceInput(f, rawValue);
    if (!r.ok) errors.push({ path: f.field, code: r.code, message: r.message });
    else if (r.value !== undefined) values[f.field] = r.value;
  };
  if (!hasUnescaped(line, '=')) {
    if (bare) put(bare, line); else errors.push({ path: '', code: 'parse', message: 'write the answer as field=value | field2=value' });
    return { values, errors };
  }
  for (const part of splitOn(line, '|')) {
    if (part.trim() === '') continue;
    const eq = splitOn(part, '=');
    if (eq.length < 2) { errors.push({ path: '', code: 'parse', message: `write "${part.trim()}" as field=value` }); continue; }
    const name = unescapeToken(eq[0]);
    const f = fields.find((x) => x.field === name);
    if (!f) { errors.push({ path: name, code: 'unknown-field', message: `"${name}" is not a field of this form${bare ? ' (a literal = in an answer is written \\=)' : ''}` }); continue; }
    put(f, eq.slice(1).join('='));
  }
  return { values, errors };
}
