// ui/public/workflows/agent-form-fields.mjs — what every part of the agent form is built from: a labelled field, a select, a
// switch, the two message slots (a rule the store refuses, a plain explanation) and the small buttons of a row.
import { button, setHidden, setText } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { makeSwitch } from '../switch.mjs';

/** The `.agent-form` host inside a pane (or the pane itself when it IS one). */
export const formHost = (root) => root.querySelector('.agent-form') || root;

/** Paint a hint slot: the text, hidden when there is none. The ports, the
 *  question forms and the agent's own rules all repaint through it. */
export const fmSetText = (el, text) => { setText(el, text); setHidden(el, !text); };

/** dataset JSON never throws the form down: a hand-mangled attribute degrades to {}. */
export const readExtra = (el) => { try { return el.dataset.extra ? JSON.parse(el.dataset.extra) : {}; } catch { return {}; } };

export function fmField(labelText, control, cls) {
  const wrap = document.createElement('div');
  wrap.className = `field${cls ? ` ${cls}` : ''}`;
  const label = document.createElement('label');
  label.textContent = labelText;
  wrap.append(label, control);
  return wrap;
}

export function fmInput(cls, value, { type = 'text', placeholder = '' } = {}) {
  const input = document.createElement('input');
  input.type = type;
  input.className = `${cls} input`;
  input.spellcheck = false;
  input.value = value == null ? '' : String(value);
  if (placeholder) input.placeholder = placeholder;
  return input;
}

export function fmSelect(cls, options, value) {
  const sel = document.createElement('select');
  sel.className = `${cls} select`;
  for (const opt of options) {
    const o = document.createElement('option');
    o.value = typeof opt === 'string' ? opt : opt.value;
    o.textContent = typeof opt === 'string' ? opt : opt.text;
    sel.appendChild(o);
  }
  sel.value = value == null ? '' : String(value);
  return sel;
}

export function fmCheck(cls, labelText, checked) {
  return makeSwitch(document, { label: labelText, checked: Boolean(checked), inputClass: cls, rowClass: 'fanout-toggle' }).row;
}

/** A RULE the store would 400 on — red. */
export function fmHint(cls) {
  const el = document.createElement('small');
  el.className = `pf-hint hint err ${cls}`.trim();
  el.hidden = true;
  return el;
}

/** An explanation, not a rule — same slot, neutral colour (never `err`). */
export function fmNote(cls) {
  const el = document.createElement('small');
  el.className = `pf-note hint ${cls}`.trim();
  el.hidden = true;
  return el;
}

export function fmMini(cls, text, title) {
  return button(document, text, { size: 'sm', cls, title });
}

// An icon-only port-row button (move up, move down, remove): its title is its name.
export function fmIconMini(cls, name, title) {
  return button(document, null, { variant: 'quiet', size: 'sm', cls: `btn-icon ${cls}`, icon: icon(document, name, 14), title, label: title });
}
