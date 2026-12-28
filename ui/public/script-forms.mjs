import { h } from './dom.mjs';
import { icon } from './icons.mjs';
import { makeSwitch } from './switch.mjs';
import { effectiveScriptParams, paramValueError, readConfigPorts } from '../../src/shared/graph/script-meta.mjs';
import { createCodeEditor } from './code-editor.mjs';
import { lintShell } from '../../src/shared/shell-lint.mjs';

export { h };
export const field = (doc, cls, label) => { const w = h(doc, 'div', `ins-f ${cls}`); w.appendChild(h(doc, 'label', 'ins-label', label)); return w; };

export function select(doc, cls, name, label, items, value, { disabled = false, title = '' } = {}) {
  const wrap = field(doc, cls, label);
  if (title) wrap.title = title;
  const sel = h(doc, 'select', 'ins-select');
  sel.dataset.field = name;
  sel.disabled = Boolean(disabled);
  const optionEl = (opt) => {
    const o = doc.createElement('option');
    o.value = opt.value; o.textContent = opt.text;
    if (opt.title) o.title = opt.title;
    if (opt.value === (value == null ? '' : String(value))) o.selected = true;
    return o;
  };
  for (const opt of items) {
    if (opt && Array.isArray(opt.items)) {
      const og = doc.createElement('optgroup');
      og.label = opt.group;
      for (const o2 of opt.items) og.appendChild(optionEl(o2));
      sel.appendChild(og);
      continue;
    }
    sel.appendChild(optionEl(opt));
  }
  const shell = h(doc, 'span', 'ins-select-wrap');
  shell.appendChild(sel);
  wrap.appendChild(shell);
  return wrap;
}

export function toggle(doc, cls, name, label, hint, { checked = false, disabled = false, title = '' } = {}) {
  const row = h(doc, 'div', `ins-tog ${cls}`);
  if (title) row.title = title;
  const sw = makeSwitch(doc, { checked, data: { field: name }, locked: disabled && title ? title : null });
  if (disabled) sw.input.disabled = true;
  const body = h(doc, 'span', 'ins-tog-b');
  body.appendChild(h(doc, 'span', 'ins-tog-t', label));
  if (hint) body.appendChild(h(doc, 'small', 'ins-tog-h', hint));
  body.appendChild(sw.row.querySelector('.switch-why'));
  sw.row.appendChild(body);
  row.appendChild(sw.row);
  return row;
}

export function number(doc, cls, name, label, value, min) {
  const wrap = field(doc, cls, label);
  const input = doc.createElement('input');
  input.type = 'number'; input.className = 'ins-number'; input.dataset.field = name;
  input.min = String(min); input.step = '1'; input.value = String(value);
  wrap.appendChild(input);
  return wrap;
}

export function text(doc, cls, name, label, value, { type = 'text', step = null } = {}) {
  const wrap = field(doc, cls, label);
  const input = doc.createElement('input');
  input.type = type; input.className = 'ins-number'; input.dataset.field = name; input.value = value == null ? '' : String(value);
  if (step) input.step = step;
  wrap.appendChild(input);
  return wrap;
}

export function textarea(doc, cls, name, label, value, rows) {
  const wrap = field(doc, cls, label);
  const ta = doc.createElement('textarea');
  ta.className = 'ins-textarea mono'; ta.dataset.field = name; ta.rows = rows; ta.spellcheck = false; ta.value = value == null ? '' : String(value);
  wrap.appendChild(ta);
  return wrap;
}

export const PARAMS_CAPTION = "Runs with worca's privileges.";

export const PARAM_EDITOR_LANGUAGE = Object.freeze({ command: 'bash', js: 'javascript', python: 'python' });

export function paramEditorLanguage(param) {
  if (param && param.type === 'command') return 'bash';
  return PARAM_EDITOR_LANGUAGE[String((param && param.language) || '')] || 'javascript';
}

export function paramEditorHook({
  doc = globalThis.document, highlight = null, editors = [], onLint = null, onExpandedChange = null, lintDelayMs,
} = {}) {
  if (typeof highlight !== 'function') return null;
  return (param, value, ctx = {}) => {
    const isCommand = param.type === 'command';
    const label = param.label || param.id;
    const ed = createCodeEditor({
      doc,
      value: value == null ? '' : String(value),
      name: `param:${param.id}`,
      language: paramEditorLanguage(param),
      rows: param.type === 'code' ? 8 : 3,
      highlight,
      expandable: true,
      title: ctx.subject ? `${ctx.subject}: ${label}` : label,
      caption: PARAMS_CAPTION,
      lint: isCommand ? lintShell : null,
      onLint: isCommand && onLint ? () => onLint(param) : null,
      onExpandedChange,
      ...(lintDelayMs === undefined ? {} : { lintDelayMs }),
    });
    editors.push(ed);
    return ed.el;
  };
}

export function renderParamsForm(meta, config, {
  doc = globalThis.document, editorFor = null, subject = (meta && (meta.displayName || meta.key)) || '',
} = {}) {
  const frag = doc.createDocumentFragment();
  const declared = Array.isArray(meta && meta.params) ? meta.params : [];
  if (!declared.length) return frag;
  frag.appendChild(h(doc, 'div', 'ins-zone', 'Params'));
  const values = effectiveScriptParams(meta, config || {});
  let captioned = false;
  for (const p of declared) {
    const name = `param:${p.id}`;
    const label = p.label || p.id;
    const value = values[p.id];
    const isCode = p.type === 'command' || p.type === 'code';
    let row;
    if (p.type === 'boolean') row = toggle(doc, 'ins-param', name, label, p.description || '', { checked: value === true });
    else if (p.type === 'enum') row = select(doc, 'ins-param', name, label, [...(value == null ? [{ value: '', text: '' }] : []), ...(p.options || []).map((o) => ({ value: o, text: o }))], value == null ? '' : value);
    else if (p.type === 'number') row = text(doc, 'ins-param', name, label, value, { type: 'number', step: 'any' });
    else if (isCode) row = textarea(doc, 'ins-param ins-param-code', name, label, value, p.type === 'code' ? 8 : 3);
    else row = text(doc, 'ins-param', name, label, value);
    if (isCode && typeof editorFor === 'function') {
      const custom = editorFor(p, value, { doc, subject });
      if (custom) row.replaceChild(custom, row.querySelector('textarea'));
    }
    if (p.required && (value === undefined || value === '')) row.classList.add('ins-missing');
    if (p.description && p.type !== 'boolean') row.title = p.description;
    frag.appendChild(row);
    if (isCode && !captioned) {
      frag.appendChild(h(doc, 'small', 'ins-caption', PARAMS_CAPTION));
      captioned = true;
    }
  }
  return frag;
}

export function collectParams(root, meta) {
  const declared = Array.isArray(meta && meta.params) ? meta.params : [];
  const values = {};
  const errors = [];
  for (const p of declared) {
    const node = root.querySelector(`[data-field="param:${p.id}"]`);
    if (!node) continue;
    let v;
    if (p.type === 'boolean') v = Boolean(node.checked);
    else if (p.type === 'number') { const n = Number(node.value); v = node.value === '' || !Number.isFinite(n) ? undefined : n; } else if (p.type === 'command' || p.type === 'code') v = node.value.trim() === '' ? undefined : node.value;
    else v = node.value === '' ? undefined : node.value;
    if (v === undefined) {
      if (p.required && (p.default === undefined || p.default === '')) errors.push(`${p.label || p.id} is required.`);
      continue;
    }
    values[p.id] = v;
    const why = paramValueError(p, v);
    if (why) errors.push(why);
  }
  return { values, errors };
}

export function renderPortEditor(rawPorts, { doc = globalThis.document, hasVerdict = false, readOnly = false } = {}) {
  const wrap = h(doc, 'div', 'ins-ports ins-port-editor');
  const raw = rawPorts && typeof rawPorts === 'object' ? rawPorts : { inputs: [], outputs: [] };
  const { errors } = readConfigPorts(raw, { hasVerdict });
  const sel = (name, items, value, opts) => {
    const s = select(doc, 'ins-pf', name, '', items.map((v) => ({ value: v, text: v })), value, opts);
    s.querySelector('label').remove();
    return s;
  };
  const check = (name, label, checked) => {
    const sw = makeSwitch(doc, { label, checked, rowClass: 'ins-pcheck', data: { field: name } });
    sw.input.disabled = readOnly;
    return sw.row;
  };
  const zone = (label, dir, list) => {
    wrap.appendChild(h(doc, 'div', 'ins-zone', label));
    list.forEach((p, i) => {
      const row = h(doc, 'div', 'ins-prow');
      row.dataset.dir = dir; row.dataset.index = String(i);
      const id = doc.createElement('input');
      id.type = 'text'; id.className = 'ins-pid mono'; id.dataset.field = `port:${dir}:${i}:id`; id.value = p.id || ''; id.placeholder = 'id'; id.disabled = readOnly;
      row.append(id, sel(`port:${dir}:${i}:type`, ['md', 'json', 'void'], p.type || 'md', readOnly ? { disabled: true } : {}));
      if (dir === 'inputs') {
        row.append(check(`port:${dir}:${i}:required`, 'required', p.required !== false), check(`port:${dir}:${i}:loop`, 'loop', p.loop === true));
      } else {
        row.appendChild(sel(`port:${dir}:${i}:when`, ['always', 'blocking', 'clean'], p.when || 'always',
          hasVerdict ? (readOnly ? { disabled: true } : {}) : { disabled: true, title: 'needs a sidecar verdict' }));
        const fn = doc.createElement('input');
        fn.type = 'text'; fn.className = 'ins-pfile mono'; fn.dataset.field = `port:${dir}:${i}:filename`; fn.value = p.filename || ''; fn.placeholder = 'name-cycle{cycle}.md';
        fn.hidden = p.type === 'void';
        fn.disabled = readOnly;
        row.appendChild(fn);
      }
      if (!readOnly) {
        const rm = h(doc, 'button', 'btn btn-sm btn-quiet btn-icon ins-prm');
        rm.type = 'button'; rm.dataset.portRemove = `${dir}:${i}`; rm.title = 'Remove';
        rm.setAttribute('aria-label', 'Remove'); rm.append(icon(doc, 'x', 14));
        row.appendChild(rm);
      }
      wrap.appendChild(row);
    });
    if (readOnly) return;
    const add = h(doc, 'button', 'ins-padd', dir === 'inputs' ? '+ input' : '+ output');
    add.type = 'button'; add.dataset.portAdd = dir;
    wrap.appendChild(add);
  };
  zone('Inputs', 'inputs', Array.isArray(raw.inputs) ? raw.inputs : []);
  zone('Outputs', 'outputs', Array.isArray(raw.outputs) ? raw.outputs : []);
  for (const e of errors) wrap.appendChild(h(doc, 'div', 'ins-perr', e));
  return wrap;
}

export function collectPorts(root) {
  const out = { inputs: [], outputs: [] };
  for (const dir of ['inputs', 'outputs']) {
    const rows = [...root.querySelectorAll(`.ins-prow[data-dir="${dir}"]`)]
      .sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index));
    for (const row of rows) {
      const val = (f) => { const n = row.querySelector(`[data-field$=":${f}"]`); return n ? n.value : ''; };
      const on = (f) => { const n = row.querySelector(`[data-field$=":${f}"]`); return !!(n && n.checked); };
      const p = { id: val('id'), type: val('type') || 'md' };
      if (dir === 'inputs') {
        p.required = on('required');
        if (on('loop')) p.loop = true;
      } else {
        const when = val('when');
        if (when) p.when = when;
        const filename = val('filename');
        if (filename && p.type !== 'void') p.filename = filename;
      }
      out[dir].push(p);
    }
  }
  return out;
}

const nextPortId = (list, base) => { let i = 0; for (;;) { const id = i ? `${base}${i + 1}` : base; if (!list.some((p) => p.id === id)) return id; i += 1; } };

export function applyPortEdit(rawPorts, { add = '', remove = '' } = {}) {
  const raw = rawPorts && typeof rawPorts === 'object' ? rawPorts : {};
  const ports = {
    inputs: (Array.isArray(raw.inputs) ? raw.inputs : []).map((p) => ({ ...p })),
    outputs: (Array.isArray(raw.outputs) ? raw.outputs : []).map((p) => ({ ...p })),
  };
  if (add === 'inputs') ports.inputs.push({ id: nextPortId(ports.inputs, 'in'), type: 'md', required: false });
  else if (add === 'outputs') { const id = nextPortId(ports.outputs, 'out'); ports.outputs.push({ id, type: 'md', when: 'always', filename: `${id}-cycle{cycle}.md` }); }
  if (remove) {
    const [dir, idx] = String(remove).split(':');
    if (ports[dir] && Number.isInteger(Number(idx)) && ports[dir][Number(idx)]) ports[dir].splice(Number(idx), 1);
  }
  return ports;
}
