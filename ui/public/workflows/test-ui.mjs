import { createDialog } from '../design-system/layers.mjs';
import { icon } from '../icons.mjs';
import { button, h as el } from '../dom.mjs';

export const BUSY_HINT = 'A test of this workflow is running. Wait for it, or stop it first.';

export function startInto(doc, node, start, dateText, { bold = false, dev = false } = {}) {
  const st = start || {};
  const name = st.ref || (dev ? st.short : '') || 'a commit';
  node.append(bold ? el(doc, 'b', '', name) : doc.createTextNode(name));
  if (dev) node.append(doc.createTextNode(' at '), el(doc, 'span', 'code', st.short || ''));
  if (st.at) node.append(doc.createTextNode(` · ${dateText(st.at)}`));
  if (!dev && st.subject) node.append(doc.createTextNode(` · "${st.subject}"`));
  return node;
}
export function pathInto(doc, node, text) {
  String(text ?? '').split(/(?<=\/)(?=.)/).forEach((p, i) => { if (i) node.append(doc.createElement('wbr')); node.append(doc.createTextNode(p)); });
  return node;
}
export function checkWords(doc, c, label) {
  const s = el(doc, 'span');
  const code = (x) => pathInto(doc, el(doc, 'span', 'code'), x);
  const codes = (list, sep) => list.forEach((x, i) => { if (i) s.append(doc.createTextNode(sep(i, list.length))); s.append(code(x)); });
  if (c && c.kind === 'command') s.append(doc.createTextNode('The command '), code(c.cmd),
    doc.createTextNode(c.metWhen === 'breaks-nothing' ? ' breaks nothing that passed before' : ' passes'));
  else if (c && c.kind === 'under' && Array.isArray(c.dirs) && c.dirs.length) {
    s.append(doc.createTextNode('Changes only files under '));
    codes(c.dirs, (i, n) => (i === n - 1 ? ' and ' : ', '));
  } else if (c && c.kind === 'unchanged' && Array.isArray(c.patterns) && c.patterns.length) {
    s.append(doc.createTextNode('Leaves these files unchanged: '));
    codes(c.patterns, () => ', ');
  } else s.textContent = label;
  return s;
}

export function mockNote(doc) {
  const p = el(doc, 'p', 'wft-mock-note');
  p.setAttribute('role', 'note');
  const words = el(doc, 'span');
  words.append(el(doc, 'b', '', 'Mock mode:'), doc.createTextNode(' the results are canned answers, not a real verdict.'));
  p.append(icon(doc, 'info', 14), words);
  return p;
}

export { el };
export const btn = (doc, label, onClick, cls = 'btn btn-sm') => button(doc, label, { cls, onClick });

export const iconBtn = (doc, name, label, onClick, cls = 'btn btn-sm btn-quiet btn-icon', size = 16) => {
  const b = btn(doc, null, onClick, cls);
  b.setAttribute('aria-label', label);
  b.append(icon(doc, name, size));
  return b;
};

export function runStatusBadge(doc, r) {
  if (r.sameAs) return el(doc, 'span', 'badge', 'Same request as another');
  if (r.status === 'done') return el(doc, 'span', 'badge green', 'Finished');
  if (r.status === 'error') return el(doc, 'span', 'badge red', 'Failed');
  return el(doc, 'span', 'badge', 'Stopped');
}

export function refusedRun(doc, { row, input, text, reason, id }) {
  const why = el(doc, 'span', 'wft-pick-why', reason || '');
  why.id = id;
  text.append(why);
  input.disabled = true;
  input.checked = false;
  input.setAttribute('aria-disabled', 'true');
  input.setAttribute('aria-describedby', id);
  row.classList.add('is-refused');
}

export const sentence = (s) => {
  const t = String(s || '').trim();
  return t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : t;
};

export function seg(doc, label, options, value, onPick) {
  const g = el(doc, 'div', 'seg');
  g.setAttribute('role', 'radiogroup');
  g.setAttribute('aria-label', label);
  const paint = (v) => {
    for (const b of g.children) {
      const on = b.dataset.value === String(v);
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  };
  for (const [v, text] of options) {
    const b = btn(doc, text, () => { paint(v); onPick(v); }, '');
    b.setAttribute('role', 'radio');
    b.dataset.value = String(v);
    g.append(b);
  }
  paint(value);
  return g;
}

export function field(doc, label, control, { id = null, hint = null, opt = null } = {}) {
  const f = el(doc, 'div', 'field');
  const l = el(doc, id ? 'label' : 'span', 'label', label);
  if (id) l.htmlFor = id;
  if (opt) l.append(el(doc, 'span', 'opt', ` ${opt}`));
  f.append(l, control);
  if (hint) f.append(el(doc, 'span', 'hint', hint));
  return f;
}

export function card(doc, title, id, hint = null, cls = '') {
  const c = el(doc, 'section', `card wft-card${cls ? ` ${cls}` : ''}`);
  const h = el(doc, 'h2', '', title);
  h.id = id;
  c.setAttribute('aria-labelledby', id);
  c.append(h);
  if (hint) c.append(el(doc, 'p', 'hint', hint));
  return c;
}

const testDialogs = new Set();
export function trackTestDialog(dlg) { testDialogs.add(dlg); return dlg; }
export function closeTestDialogs() {
  for (const d of [...testDialogs]) { testDialogs.delete(d); try { d.close(); } catch {} }
}

export function testDialog({ doc, win, title, body, confirmLabel, onConfirm, onRemove = null, footStart = null, width = 'md', kind = 'decision', isDirty = null }) {
  const dlg = trackTestDialog(createDialog({ doc, win, width, kind, isDirty }));
  const h = el(doc, 'h2', 'mk-dialog-title', title);
  h.id = 'mk-dialog-title';
  const error = el(doc, 'p', 'hint err wft-dlg-error');
  error.setAttribute('aria-live', 'polite');
  const foot = [];
  if (onRemove) foot.push(btn(doc, 'Remove', () => { const next = onRemove(); dlg.close(); if (next && typeof next.focus === 'function') next.focus(); }, 'btn btn-danger wft-dlg-remove'));
  if (footStart) { footStart.classList.add('mk-foot-start'); foot.unshift(footStart); }
  foot.push(btn(doc, 'Cancel', () => dlg.close(), 'btn'));
  const ok = btn(doc, confirmLabel, async () => {
    if (ok.disabled) return;
    error.textContent = '';
    ok.disabled = true;
    dlg.setBusy(true);
    let res;
    try { res = await onConfirm(); } catch (e) { res = { ok: false, error: e && e.message ? e.message : String(e) }; }
    dlg.setBusy(false);
    ok.disabled = false;
    if (res && res.ok) dlg.close(); else error.textContent = (res && res.error) || 'That did not work. Try again.';
  }, 'btn btn-primary wft-dlg-ok');
  foot.push(ok);
  dlg.replace({ head: [h], body: [...body, error], foot });
  dlg.open();
  return Object.assign(dlg, { okButton: ok, errorLine: error });
}

export const NOTE_LABEL = 'What a good result has';
export const NOTE_OPT = 'in your own words';
export const NOTE_HINT = 'A note for people. Worca does not check it.';
export const NOTE_HINT_SUGGEST = 'Worca can turn your note into criteria. You choose which to keep.';
export function noteField(doc, textarea, { hint = NOTE_HINT } = {}) {
  return field(doc, NOTE_LABEL, textarea, { id: textarea.id, hint, opt: NOTE_OPT });
}
