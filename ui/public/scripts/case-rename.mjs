// ui/public/scripts/case-rename.mjs — the name of a test case on the bench: the id made from it, and renaming it in its row, where
// the name turns into a box and back.
import { CASE_ID_RE, MAX_CASE_NAME } from '../../../src/shared/graph/script-cases.mjs';

/** `commit(caseId, name)`: the person is done with the name. */
export function createCaseRename({ doc, commit }) {
  let open = null;       // { id, box } while a name is typed
  // Why: Some browsers fire blur on a focused box that is removed: the half-typed name would be saved.
  let moving = false;    // a repaint takes the box away: that blur is not the person leaving it

  /** Enter commits, Escape cancels, blur commits. No prompt. `typed`: goes on with a rename in a repainted row. */
  function begin(row, typed = null) {
    if (row.querySelector('.bench-case-rename-input')) return;
    const id = row.dataset.caseId;
    const label = row.querySelector('.bench-case-name');
    const box = doc.createElement('input');
    box.type = 'text'; box.className = 'input bench-case-rename-input';
    box.value = typed ? typed.value : label.textContent; box.maxLength = MAX_CASE_NAME;
    box.setAttribute('aria-label', 'Case name');
    let settled = false;
    const finish = (keep) => {
      if (settled || moving) return;
      settled = true;
      if (open && open.box === box) open = null;
      const value = box.value.trim();
      box.replaceWith(label);
      if (keep) commit(id, value);
    };
    box.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    });
    box.addEventListener('blur', () => finish(true));
    label.replaceWith(box);
    box.focus();
    if (typed) box.setSelectionRange(typed.from, typed.to); else box.select();
    open = { id, box };
  }

  /** `swap()` puts the list `fresh` on the page: another case was saved, and a name being typed goes on in its new row. */
  function moveTo(fresh, swap) {
    const was = open && { id: open.id, value: open.box.value, from: open.box.selectionStart, to: open.box.selectionEnd };
    open = null;
    moving = true;
    try { swap(); } finally { moving = false; }
    const row = was && [...fresh.querySelectorAll('.bench-case-row')].find((r) => r.dataset.caseId === was.id);
    if (row) begin(row, was);
  }
  return { begin, moveTo };
}

/** A case id slugged from its name and made unique. Always CASE_ID_RE: lowercase,
 *  non-alphanumerics collapsed to `-`, a leading letter forced, 64 characters. */
export function caseIdFrom(name, taken = []) {
  const held = new Set(taken);
  let base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!base) base = 'case';
  if (!/^[a-z]/.test(base)) base = `c-${base}`;
  base = base.slice(0, 60).replace(/-+$/, '') || 'case';
  for (let i = 1; ; i += 1) {
    const id = i === 1 ? base : `${base}-${i}`;
    if (!held.has(id) && CASE_ID_RE.test(id)) return id;
  }
}
