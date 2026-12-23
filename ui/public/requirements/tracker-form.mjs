// ui/public/requirements/tracker-form.mjs — the fields and lines the export and the import dialogs share: a tracker's connection as a
// select value, selects and labels that keep what the person is doing across an answer, a ticket's text, and a dialog's state area.
import { h, icon, ICONS } from './parts.mjs';

export const connValue = (c) => `${c.plugin}|${c.sourceId}|${c.profile || ''}`;
export const connFrom = (v) => { const [plugin, sourceId, profile] = String(v || '').split('|'); return { plugin, sourceId, profile: profile || null }; };
/** A field: its label (a <label for> when it names a control, else a caption), the control, an optional hint. */
export function exportField(labelFor, labelKids, control, hint = null, hintId = null) {
  return h('div', { class: 'field req-export-fld' },
    labelFor ? h('label', { for: labelFor }, ...[].concat(labelKids)) : h('span', { class: 'req-export-fl' }, ...[].concat(labelKids)),
    ...[].concat(control), hint ? h('p', { class: 'hint', id: hintId, text: hint }) : null);
}
/** The Labels field's typed text and caret, for a caller that rebuilds the field (labelsField's `draft`). */
export const labelDraft = () => ({ value: '', sel: null });
/** Labels as chips, each with a remove button, and a field at the end of the chips' row that adds one (Enter or a comma);
 *  `fixed` (worca-FEAT-7) last and for good. The field is built once: adding or removing a label redraws only the
 *  chips, so what is typed, its caret and an IME composition stay. A caller that rebuilds the whole field passes `draft`
 *  (labelDraft()), which the new field starts from (its caret comes back when it takes the focus). onChange(next, focusUi). */
export function labelsField({ id, ui, labels, fixed = null, onChange, draft = null }) {
  let list = [...labels];
  const input = h('input', { type: 'text', id, class: 'req-export-labin', placeholder: 'Add a label', 'data-ui': `${ui}-in`,
    'aria-describedby': fixed ? `${id}-fixed` : null });
  const keep = () => {
    if (!draft) return;
    draft.value = input.value;
    draft.sel = [input.selectionStart, input.selectionEnd, input.selectionDirection || 'none'];
  };
  if (draft) {
    input.value = draft.value || '';
    for (const ev of ['input', 'keyup', 'mouseup', 'select', 'blur']) input.addEventListener(ev, keep);
    input.addEventListener('focus', () => {
      if (draft.sel && input.value === draft.value) { try { input.setSelectionRange(...draft.sel); } catch { /* not a text field */ } }
    });
  }
  const fixedChip = fixed ? h('span', { class: 'chip req-export-lab req-export-fixed', 'aria-describedby': `${id}-fixed`, text: fixed }) : null;
  const chips = h('div', { class: 'req-export-chips' }, fixedChip, input);
  const set = (next) => {
    list = next;
    for (const el of [...chips.querySelectorAll('.req-export-lab:not(.req-export-fixed)')]) el.remove();
    list.forEach((l, i) => chips.insertBefore(h('span', { class: 'chip req-export-lab' }, h('span', { text: l }),
      h('button', { type: 'button', class: 'req-export-x', 'aria-label': `Remove label ${l}`, 'data-ui': `${ui}-x-${i}`,
        onclick: () => { set(list.filter((_, j) => j !== i)); input.focus(); onChange(list, `${ui}-in`); } },
      icon(ICONS.remove, { size: 12 }))), fixedChip || input));
  };
  set(list);
  const add = () => { const v = input.value.trim(); if (!v) return; input.value = ''; keep(); set([...list, v]); input.focus(); onChange(list, `${ui}-in`); };
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;   // Enter that commits an IME composition adds nothing
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
  });
  return h('div', { class: 'field req-export-fld' }, h('label', { for: id }, 'Labels'), chips,
    fixed ? h('p', { class: 'hint', id: `${id}-fixed`, text: `${fixed} stays: Worca uses this label to find the ticket again.` }) : null);
}

/** Markdown as the tracker will show it: headings, lists and paragraphs as text nodes, never HTML. */
export function mdBlocks(md) {
  const out = [];
  let list = null;
  for (const line of String(md || '').split('\n')) {
    const hd = /^#{1,6}\s+(.*)$/.exec(line);
    const li = /^(?:(-)|\d+\.)\s+(.*)$/.exec(line);
    if (hd) { list = null; out.push(h('h4', { text: hd[1] })); }
    else if (li) {
      const tag = li[1] ? 'ul' : 'ol';
      if (!list || list.tagName.toLowerCase() !== tag) { list = h(tag); out.push(list); }
      list.append(h('li', { text: li[2] }));
    } else if (line.trim()) { list = null; out.push(h('p', { class: /^From Worca /.test(line) ? 'req-export-sig' : null, text: line })); }
    else list = null;
  }
  return out;
}

/** A dialog's state area: one persistent role=alert line (its text changes, the node stays), the state's
 *  own buttons and an optional hint under the buttons. `els`: all three in that order; a dialog
 *  with a footer puts `top` (the alert and the buttons) above it and `hint` at its end, under the footer's buttons.
 *  `warn`: an amber caution, not an error. */
export function stateBox() {
  const alert = h('p', { class: 'form-msg err req-export-alert', role: 'alert' });
  const hint = h('p', { class: 'hint req-export-alert-hint', hidden: true });
  const btns = h('div', { class: 'req-export-alert-btns', hidden: true });
  return {
    els: [alert, btns, hint],
    top: [alert, btns],
    hint,
    clear() { alert.replaceChildren(); alert.classList.remove('is-warn'); hint.hidden = true; hint.textContent = ''; btns.hidden = true; btns.replaceChildren(); },
    show(kids, { note = null, buttons = [], warn = false } = {}) {
      alert.replaceChildren(...[].concat(kids));
      alert.classList.toggle('is-warn', warn);
      hint.textContent = note || '';
      hint.hidden = !note;
      // the same buttons again (a Try again that failed again) stay where they are: re-inserting them would drop the focus
      const same = buttons.length === btns.children.length && buttons.every((b, i) => btns.children[i] === b);
      if (!same) btns.replaceChildren(...buttons);
      btns.hidden = !buttons.length;
    },
  };
}
/** The focus was on a control a state just hid or removed (or nowhere): it goes to `to`. Left alone anywhere else. */
export function focusLost(to) {
  const a = document.activeElement;
  if (!a || a === document.body || !a.isConnected || a.hidden) to.focus();
}

/** Its selects remember what they were last drawn with; `dialogGen()` is the page's number for the dialog on screen, raised by every
 *  open and close, and `shownDialog()` that dialog, or null. */
export function createTrackerForm({ dialogGen, shownDialog }) {
  /** The dialog opened as generation `g` is still the one on screen. */
  const live = (g) => g === dialogGen() && !!shownDialog();

  /** A select's options as they were last drawn (syncSelect compares against it). */
  const selectSig = new WeakMap();
  /** Puts `list` ({ value, label }) in `sel` and selects `value`. Options that did not change are left alone, so a dropdown
   *  the user has open stays open and an answer that changes nothing redraws nothing; a value not in the list is left as is. */
  function syncSelect(sel, list, value) {
    const items = list || [];
    const sig = JSON.stringify(items.map((o) => [o.value, o.label]));
    if (selectSig.get(sel) !== sig) {
      sel.replaceChildren(...items.map((o) => h('option', { value: o.value, text: o.label })));
      selectSig.set(sel, sig);
    }
    const v = value == null ? '' : String(value);
    if (items.some((o) => String(o.value) === v) && sel.value !== v) sel.value = v;
  }
  /** A select in upstream's .select-wrap; `list` of { value, label }. Redraw its options with syncSelect. */
  function exportSelect({ id = null, ui, list, value, onchange, label = null, disabled = false, describedBy = null }) {
    const s = h('select', { id, 'data-ui': ui, 'aria-label': label, 'aria-describedby': describedBy, disabled, onchange });
    syncSelect(s, list, value);
    return h('div', { class: 'select-wrap' }, s);
  }
  return { live, syncSelect, exportSelect };
}
