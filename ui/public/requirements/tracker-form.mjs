import { h, icon, ICONS } from './parts.mjs';

export const connValue = (c) => `${c.plugin}|${c.sourceId}|${c.profile || ''}`;
export const connFrom = (v) => { const [plugin, sourceId, profile] = String(v || '').split('|'); return { plugin, sourceId, profile: profile || null }; };
export function exportField(labelFor, labelKids, control, hint = null, hintId = null) {
  return h('div', { class: 'field req-export-fld' },
    labelFor ? h('label', { for: labelFor }, ...[].concat(labelKids)) : h('span', { class: 'req-export-fl' }, ...[].concat(labelKids)),
    ...[].concat(control), hint ? h('p', { class: 'hint', id: hintId, text: hint }) : null);
}
export const labelDraft = () => ({ value: '', sel: null });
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
      if (draft.sel && input.value === draft.value) { try { input.setSelectionRange(...draft.sel); } catch {} }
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
    if (e.isComposing) return;
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
  });
  return h('div', { class: 'field req-export-fld' }, h('label', { for: id }, 'Labels'), chips,
    fixed ? h('p', { class: 'hint', id: `${id}-fixed`, text: `${fixed} stays: Worca uses this label to find the ticket again.` }) : null);
}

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
      const same = buttons.length === btns.children.length && buttons.every((b, i) => btns.children[i] === b);
      if (!same) btns.replaceChildren(...buttons);
      btns.hidden = !buttons.length;
    },
  };
}
export function focusLost(to) {
  const a = document.activeElement;
  if (!a || a === document.body || !a.isConnected || a.hidden) to.focus();
}

export function createTrackerForm({ dialogGen, shownDialog }) {
  const live = (g) => g === dialogGen() && !!shownDialog();

  const selectSig = new WeakMap();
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
  function exportSelect({ id = null, ui, list, value, onchange, label = null, disabled = false, describedBy = null }) {
    const s = h('select', { id, 'data-ui': ui, 'aria-label': label, 'aria-describedby': describedBy, disabled, onchange });
    syncSelect(s, list, value);
    return h('div', { class: 'select-wrap' }, s);
  }
  return { live, syncSelect, exportSelect };
}
