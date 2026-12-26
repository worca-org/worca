import { ASK_CATALOG_VERSION } from '../../../src/shared/forms/catalog.mjs';
import { effectiveItem, whenOk, visibleFields } from '../../../src/shared/forms/layout.mjs';
import { collectAnswer } from '../../../src/shared/forms/answer.mjs';
import { h } from './dom.mjs';
import { INPUT_WIDGETS_TABLE, EMPTY } from './widgets-input.mjs';
import { DISPLAY_WIDGETS_TABLE } from './widgets-display.mjs';
import { LAYOUT_WIDGETS_TABLE } from './widgets-layout.mjs';

let mountSeq = 0;

const WIDGETS = Object.assign(Object.create(null),
  DISPLAY_WIDGETS_TABLE, LAYOUT_WIDGETS_TABLE, INPUT_WIDGETS_TABLE);

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function seedDefaults(props) {
  const out = Object.create(null);
  for (const [k, s] of Object.entries(props || {})) {
    if (s && s.default !== undefined) out[k] = clone(s.default);
  }
  return out;
}

export function renderAskForm(ask, {
  doc = globalThis.document,
  fileUrl = null, readonly = false, values = null, onChange = null,
  loadText = null, markdown = null, highlight = null,
  catalogVersion = ASK_CATALOG_VERSION,
} = {}) {
  const schema = (ask && ask.answerSchema) || { type: 'object', properties: {} };
  const props = schema.properties || {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const layout = Array.isArray(ask && ask.layout) ? ask.layout : [];
  const files = Array.isArray(ask && ask.files) ? ask.files : [];
  const base = `af${(mountSeq += 1)}-`;
  const ro = Boolean(readonly);

  // Why: A plain object would show an inherited function in a field an agent names `constructor`.
  const state = Object.assign(Object.create(null),
    values && typeof values === 'object' ? clone(values) : seedDefaults(props));
  const conds = [];
  const slots = new Map();
  const mdBoxes = [];
  const disposers = [];
  let disposed = false;

  function clearError(field) {
    const slot = slots.get(field);
    if (!slot) return;
    slot.textContent = '';
    slot.hidden = true;
    const fld = slot.parentNode;
    if (fld && fld.classList) fld.classList.remove('af-bad');
  }

  function setValue(field, v) {
    if (ro || disposed) return;
    if (EMPTY(v)) delete state[field]; else state[field] = v;
    clearError(field);
    refresh();
  }

  const ctx = {
    doc,
    ask: ask || {},
    data: (ask && ask.data) || {},
    base,
    readonly: ro,
    catalogVersion,
    props,
    required,
    values: state,
    schemaOf: (field) => (Object.hasOwn(props, field) ? props[field] : {}),
    idFor: (suffix) => `${base}${String(suffix).replace(/[^A-Za-z0-9_-]/g, '_')}`,
    get: (field) => state[field],
    set: setValue,
    isRequired: (field) => required.includes(field),
    errSlot(field) {
      const el = h(doc, 'div', 'af-err');
      el.setAttribute('role', 'alert');
      el.hidden = true;
      slots.set(field, el);
      return el;
    },
    fileFor: (rel) => files.find((f) => f && f.rel === rel) || null,
    fileUrl: (index) => {
      if (typeof fileUrl !== 'function') return null;
      const u = fileUrl(index);
      return typeof u === 'string' && u !== '' ? u : null;
    },
    loadText: typeof loadText === 'function'
      ? (index) => { try { return Promise.resolve(loadText(index)); } catch (e) { return Promise.reject(e); } }
      : null,
    markdown: typeof markdown === 'function' ? markdown : null,
    highlight: typeof highlight === 'function' ? highlight : null,
    own(fn) { if (typeof fn === 'function' && !disposed) disposers.push(fn); },
    isDisposed: () => disposed,
    trackMarkdown(el, text) {
      let box = mdBoxes.find((b) => b.el === el);
      if (!box) { box = { el, text: '', done: false }; mdBoxes.push(box); }
      box.text = String(text == null ? '' : text);
      box.done = false;
      el.classList.remove('artifact-markdown');
      el.textContent = box.text;
      paintBox(box);
    },
    render: renderItems,
  };

  function renderItems(items) {
    const out = [];
    for (const raw of Array.isArray(items) ? items : []) {
      const item = effectiveItem(raw, catalogVersion);
      if (!item || !item.widget) continue;
      const make = WIDGETS[item.widget];
      if (typeof make !== 'function') continue;
      const el = make(item, ctx);
      if (!el) continue;
      if (item.when) {
        conds.push({ el, when: item.when });
        el.hidden = !whenOk(item.when, state);
      }
      out.push(el);
    }
    return out;
  }

  function collect() {
    return collectAnswer(ask || { layout }, schema, state);
  }

  function progress() {
    const vis = new Set(visibleFields(layout, state));
    const req = required.filter((f) => vis.has(f));
    const done = req.filter((f) => {
      const v = state[f];
      return !EMPTY(v) && !(Array.isArray(v) && v.length === 0);
    }).length;
    return { done, total: req.length };
  }

  function refresh() {
    for (const c of conds) c.el.hidden = !whenOk(c.when, state);
    if (typeof onChange === 'function') {
      try { onChange(collect()); } catch {}
    }
  }

  function setErrors(errors) {
    for (const field of slots.keys()) clearError(field);
    for (const e of Array.isArray(errors) ? errors : []) {
      const field = String((e && e.path) || '').split(/[.[]/)[0];
      const slot = slots.get(field);
      if (!slot) continue;
      slot.textContent = String((e && e.message) || (e && e.code) || 'Invalid.');
      slot.hidden = false;
      const fld = slot.parentNode;
      if (fld && fld.classList) fld.classList.add('af-bad');
    }
  }

  function paintBox(box) {
    if (disposed || box.done || typeof ctx.markdown !== 'function') return false;
    let out = null;
    try { out = ctx.markdown(box.text); } catch { out = null; }
    if (!out || out.kind !== 'md') return false;
    box.el.replaceChildren(out.frag);
    box.el.classList.add('artifact-markdown');
    box.done = true;
    if (ctx.highlight) { try { void ctx.highlight(box.el); } catch {} }
    return true;
  }

  function paintMarkdown() {
    for (const box of mdBoxes) paintBox(box);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const fn of disposers.splice(0)) { try { fn(); } catch {} }
    conds.length = 0;
    mdBoxes.length = 0;
    slots.clear();
  }

  const el = h(doc, 'div', ro ? 'af-form af-readonly' : 'af-form');
  for (const node of renderItems(layout)) el.appendChild(node);

  return {
    el,
    collect,
    setErrors,
    dispose,
    progress,
    paintMarkdown,
    setValue,
    own: ctx.own,
    snapshot: () => clone(state),
  };
}
