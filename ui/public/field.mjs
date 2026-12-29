import { h } from './dom.mjs';

const KINDS = Object.freeze(['text', 'number', 'select', 'textarea']);
const SIZES = Object.freeze({ medium: '', 'small-input': 'input-sm', 'small-select': 'select-sm' });

export const FIELD_OPTIONS = Object.freeze({ kind: KINDS, size: Object.freeze(Object.keys(SIZES)) });

export const FIELD_CLASSES = Object.freeze(new Set(['input', 'select', 'textarea', 'select-wrap', 'select-fit', 'input-sm', 'select-sm', 'field-invalid', 'field-clear', 'input-strong', 'select-strong', 'textarea-lg', 'textarea-line', 'hint-box']));

let seq = 0;

export function makeField(doc, { kind, label, ariaLabel, value, options = [], size = 'medium', hint, hook, data = {} } = {}) {
  if (!KINDS.includes(kind)) throw new RangeError(`field: unknown kind "${kind}" (${KINDS.join(', ')})`);
  if (!Object.hasOwn(SIZES, size)) throw new RangeError(`field: unknown size "${size}" (${FIELD_OPTIONS.size.join(', ')})`);
  const fits = kind === 'select' ? 'small-select' : 'small-input';
  if (size !== 'medium' && size !== fits) throw new RangeError(`field: size "${size}" does not fit a ${kind} field (use ${fits})`);
  if (!label && !ariaLabel) throw new RangeError('field: needs a label or an ariaLabel');
  const extra = (Array.isArray(hook) ? hook : String(hook ?? '').split(/\s+/)).filter(Boolean);
  for (const c of extra) if (FIELD_CLASSES.has(c)) throw new RangeError(`field: hook "${c}" is a library class; use an option instead`);

  const id = `fld-${++seq}`;
  const row = h(doc, 'div', ['field', ...extra].join(' '));
  const cls = [kind === 'select' ? 'select' : kind === 'textarea' ? 'textarea' : 'input', SIZES[size]].filter(Boolean).join(' ');
  let input;
  if (kind === 'select') {
    input = h(doc, 'select', cls);
    for (const o of options) {
      const opt = h(doc, 'option', '', typeof o === 'string' ? o : o.label);
      opt.value = typeof o === 'string' ? o : o.value;
      input.append(opt);
    }
  } else if (kind === 'textarea') {
    input = h(doc, 'textarea', cls);
  } else {
    input = h(doc, 'input', cls);
    input.type = kind;
  }
  input.id = id;
  if (value != null) input.value = String(value);
  if (ariaLabel) input.setAttribute('aria-label', ariaLabel);
  for (const [k, v] of Object.entries(data)) input.dataset[k] = v;
  if (label) {
    const l = h(doc, 'label', '', label);
    l.htmlFor = id;
    row.append(l);
  }
  if (kind === 'select') {
    const wrap = h(doc, 'span', 'select-wrap');
    wrap.append(input);
    row.append(wrap);
  } else row.append(input);

  let hintEl = null;
  const describe = (on) => {
    const rest = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter((t) => t && t !== `${id}-hint`);
    const all = on ? [`${id}-hint`, ...rest] : rest;
    if (all.length) input.setAttribute('aria-describedby', all.join(' ')); else input.removeAttribute('aria-describedby');
  };
  const setHint = (text) => {
    if (!text) {
      hintEl?.remove();
      hintEl = null;
      describe(false);
      return;
    }
    if (!hintEl) {
      hintEl = h(doc, 'span', 'hint');
      hintEl.id = `${id}-hint`;
      row.append(hintEl);
      describe(true);
    }
    hintEl.textContent = text;
  };
  setHint(hint);
  return { row, input, setHint };
}
