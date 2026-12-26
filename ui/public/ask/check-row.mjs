import { icon } from '../icons.mjs';
import { paintStatusDot } from '../status-dot.mjs';
import { h as make } from '../dom.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';

const failing = (check) => (check && Array.isArray(check.items) ? check.items : []).filter((it) => !it.pass);

export function checkLine(check, name = 'Shape') {
  const n = failing(check).length;
  const score = check && Number.isFinite(check.total) ? `${name} ${check.passed}/${check.total}` : `${name} check`;
  return n ? `${score} · ${n} to fix` : score;
}

export function fold(b, region, onOpen) {
  b.setAttribute('aria-expanded', 'false');
  b.addEventListener('click', () => {
    region.hidden = !region.hidden;
    b.setAttribute('aria-expanded', String(!region.hidden));
    if (!region.hidden && onOpen) onOpen();
  });
  return b;
}

export function swapOpen(b, region, cancel, onOpen, onClose) {
  b.setAttribute('aria-expanded', 'false');
  const show = (open) => { region.hidden = !open; b.hidden = open; b.setAttribute('aria-expanded', String(open)); };
  b.addEventListener('click', () => { show(true); if (onOpen) onOpen(); });
  if (cancel.__swapClose) cancel.removeEventListener('click', cancel.__swapClose);
  cancel.__swapClose = (e) => { e.stopPropagation(); show(false); if (onClose) onClose(); b.focus(); };
  cancel.addEventListener('click', cancel.__swapClose);
  return b;
}

export function checkMark(doc, kind, cls = '') {
  const mark = doc.createElement('span');
  mark.className = `plan-check-mark${cls}`;
  if (kind === 'wait' || kind === 'live' || kind === 'paused') {
    mark.classList.add(`is-${kind}`);
    const dot = doc.createElement('span');
    const state = kind === 'wait' ? 'waiting' : kind === 'live' ? 'working' : 'paused';
    paintStatusDot(dot, { state, ...RUN_STATES[state] });
    mark.append(dot);
  }
  else if (kind === 'check' || kind === 'x' || kind === 'none') mark.append(icon(doc, kind, 12));
  else mark.textContent = kind;
  return mark;
}

export function iconCell(doc, ic) {
  if (ic !== '' && !(ic && ic.name)) return null;
  const e = doc.createElement('span');
  e.className = 'plan-check-icon';
  if (ic === '') { e.setAttribute('aria-hidden', 'true'); return e; }
  e.setAttribute('role', 'img'); e.setAttribute('aria-label', ic.label); e.title = ic.label;
  e.appendChild(icon(doc, ic.name, 14));
  return e;
}

export function buildCheckRows(doc, check) {
  const h = (tag, cls, text) => make(doc, tag, cls, text);
  return (check && Array.isArray(check.items) ? check.items : []).map((it) => {
    const met = it.pass && !it.state;
    const row = h('div', `plan-check-row${met ? ' ok' : ''}`);
    for (const [k, v] of Object.entries(it.data || {})) if (v != null) row.dataset[k] = v;
    if (!it.noMark) {
      const mark = checkMark(doc, it.mark || (it.state === 'dropped' ? 'none' : met ? 'check' : 'x'));
      mark.setAttribute('aria-label', it.ariaLabel || (it.pass ? 'met' : 'unmet'));
      if (typeof it.markRole === 'string') mark.setAttribute('role', it.markRole);
      row.appendChild(mark);
    }
    const ic = iconCell(doc, it.icon);
    if (ic) row.appendChild(ic);
    const noted = it.note != null;
    const idCol = !!it.idCol && typeof it.id === 'string';
    if (it.tip) { row.title = it.tip; if (!idCol && !it.quietTip) row.appendChild(h('span', 'sr-only', noted && it.id ? it.id : it.tip)); }
    if (idCol) row.appendChild(h('span', 'plan-check-id', it.id));
    const text = idCol || it.textWrap ? row.appendChild(h('span', 'plan-check-text')) : row;
    text.appendChild(h('span', 'plan-check-label', it.label));
    if (typeof it.srText === 'string' && it.srText) text.appendChild(h('span', 'sr-only', it.srText));
    if (noted) {
      const note = (it.noteEnd ? row : text).appendChild(h('span', 'plan-check-detail', it.note));
      if (it.noteLead) {
        const a = h('a', 'rd-fact-link', it.noteLead.text);
        a.setAttribute('href', it.noteLead.href);
        note.replaceChildren(a, `${typeof it.noteSep === 'string' ? it.noteSep : ' · '}${it.note}`);
      }
    }
    else if (!it.pass && it.detail) text.appendChild(h('span', 'plan-check-detail', it.detail));
    if (it.action) row.appendChild(it.action);
    return row;
  });
}

export function buildCheckFold(doc, check, name = 'Shape', opts = {}) {
  const rows = doc.createElement('div'); rows.className = 'plan-checks'; rows.hidden = true;
  const line = doc.createElement('button'); line.type = 'button'; line.className = 'btn plan-fold plan-check-line';
  const text = doc.createElement('span'); text.className = 'plan-fold-text';
  const chev = doc.createElement('span'); chev.className = 'plan-chev'; chev.textContent = '›'; chev.setAttribute('aria-hidden', 'true');
  line.append(text, chev);
  fold(line, rows);
  if (opts.open) { rows.hidden = false; line.setAttribute('aria-expanded', 'true'); }
  const update = (c) => {
    text.textContent = opts.text ? opts.text(c) : checkLine(c, name);
    rows.replaceChildren(...(opts.rows ? opts.rows(doc, c) : buildCheckRows(doc, c)));
  };
  update(check);
  return { line, rows, update };
}
