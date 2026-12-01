// ui/public/shape/stop-anatomy.mjs — the action row of a described stop (docs/design-system.md "Stop anatomy"): the
// "Then: …" line, at most one other button and the one main button, in that order, from the shared description
// (src/shared/shape/stop-description.mjs). An off main button stays focusable and says why in its tooltip and
// aria-description, never in a visible line; so does an off other button (slice 9: Agree while a requirement check
// fails), which keeps the Then line, since only an off main drops it. `more` (a card's ⋯) closes the row, after the
// main button. The row keeps `.plan-actions`, the foot the focus rule reads.

function rowButton(doc, cls, text, onClick, off = null) {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = `btn ${cls}`;
  b.textContent = text;
  if (off) {
    b.setAttribute('aria-disabled', 'true');
    b.title = off;
    b.setAttribute('aria-description', off);
  }
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (b.getAttribute('aria-disabled') !== 'true') onClick();
  });
  return b;
}

/** The action row for `desc` ({then, main, other, offReason}; `other.offReason` turns the other button off);
 *  `onMain` / `onOther` answer the stop, `more` is appended last. */
export function renderStopActions(doc, desc, { onMain = () => {}, onOther = () => {}, more = null } = {}) {
  const row = doc.createElement('div');
  row.className = 'plan-actions stopa-actions';
  const off = desc.main && desc.offReason ? desc.offReason : null;
  if (desc.then && desc.main && !off) {
    const then = doc.createElement('p');
    then.className = 'stopa-then';
    const strong = doc.createElement('strong');
    strong.textContent = 'Then:';
    then.append(strong, ` ${desc.then}`);
    row.appendChild(then);
  }
  if (desc.other) row.appendChild(rowButton(doc, 'btn-quiet stopa-other', desc.other.label, onOther, desc.other.offReason || null));
  if (desc.main) row.appendChild(rowButton(doc, 'btn-primary stopa-main', desc.main.label, onMain, off));
  else row.dataset.noPrimary = '';
  if (more) row.appendChild(more);
  return row;
}
