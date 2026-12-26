import { paintStatusDot, DONE_CHECK } from '../status-dot.mjs';
import { paintPiece, PIECE_KINDS } from './widget-pieces.mjs';
import { icon } from '../icons.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';
import { splitBranchTail } from '../../../src/shared/run-card-words.mjs';
import { h as make, setText, setAttr } from '../dom.mjs';

export const MARK_DOTS = Object.freeze({
  done: DONE_CHECK,
  work: Object.freeze({ ...RUN_STATES.working, state: 'working' }),
  ask: Object.freeze({ ...RUN_STATES['needs-you'], state: 'needs-you' }),
  wait: Object.freeze({ ...RUN_STATES.waiting, state: 'waiting' }),
  failed: Object.freeze({ ...RUN_STATES.failed, state: 'failed' }),
  todo: Object.freeze({ word: 'Not started', dot: 'todo', pulse: false, symbol: null, state: 'todo' }),
});
const HELD_LABELS = Object.freeze({ waiting: 'Waiting for your answer', starting: 'Starting', scheduled: 'Scheduled' });
const BUTTON_STATES = new Set(['ready', 'waiting', 'starting', 'scheduled']);
export function buttonLabel(button) {
  const b = button || {};
  return Object.hasOwn(HELD_LABELS, b.state) ? HELD_LABELS[b.state] : String(b.label ?? '');
}
export const buttonPressable = (button) => !!button && (button.state || 'ready') === 'ready' && !button.busy;

export function paintButtonFace(doc, b, button) {
  const state = BUTTON_STATES.has(button.state) ? button.state : 'ready';
  let label = b.querySelector(':scope > .chat-widget-btn-label');
  if (!label) { label = make(doc, 'span', 'chat-widget-btn-label'); b.replaceChildren(label); }
  setAttr(b, 'data-button', String(button.id ?? ''));
  setAttr(b, 'data-state', state);
  setText(label, buttonLabel(button));
  const clock = b.querySelector(':scope > .chat-widget-btn-ic');
  if (state === 'scheduled') { if (!clock) b.prepend(icon(doc, 'schedule', 16, 'ic chat-widget-btn-ic')); }
  else if (clock) clock.remove();
  const dots = b.querySelector(':scope > .chat-widget-btn-dots');
  if (state === 'starting' || button.busy) {
    if (!dots) {
      const d = make(doc, 'span', 'chat-widget-btn-dots');
      d.setAttribute('aria-hidden', 'true');
      d.append(make(doc, 'span'), make(doc, 'span'), make(doc, 'span'));
      b.append(d);
    }
  } else if (dots) dots.remove();
  if (buttonPressable(button)) {
    if (b.hasAttribute('aria-disabled')) b.removeAttribute('aria-disabled');
  } else setAttr(b, 'aria-disabled', 'true');
  if (button.busy) setAttr(b, 'aria-busy', 'true');
  else if (b.hasAttribute('aria-busy')) b.removeAttribute('aria-busy');
}

const NAMED = new Set(['ask', 'failed']);

let idSeq = 0;
const cards = new WeakMap();

function flag(n, name, on) {
  if (on && !n.hasAttribute(name)) n.setAttribute(name, '');
  else if (!on && n.hasAttribute(name)) n.removeAttribute(name);
}

function build(doc) {
  const n = ++idSeq;
  const el = make(doc, 'section', 'chat-widget');
  const head = make(doc, 'div', 'chat-widget-head');
  const h3 = make(doc, 'h3', 'chat-widget-title');
  const fold = make(doc, 'button', 'chat-widget-fold');
  fold.type = 'button';
  fold.id = `cwg-${n}-t`;
  fold.setAttribute('aria-controls', `cwg-${n}-r`);
  const name = make(doc, 'span', 'chat-widget-name');
  const sub = make(doc, 'span', 'chat-widget-sub');
  const chev = icon(doc, 'chevron-down', 14, 'ic chat-widget-chev');
  fold.append(name, chev);
  h3.append(fold);
  const hide = make(doc, 'button', 'btn btn-sm btn-quiet btn-icon chat-widget-hide');
  hide.type = 'button';
  hide.title = 'Hide';
  hide.append(icon(doc, 'x', 14));
  head.append(h3, hide);
  const segs = make(doc, 'div', 'chat-widget-segs');
  segs.setAttribute('aria-hidden', 'true');
  segs.hidden = true;
  const ul = make(doc, 'ul', 'chat-widget-rows');
  ul.id = `cwg-${n}-r`;
  el.append(head, segs, ul);
  const btns = make(doc, 'div', 'chat-widget-btns');

  const state = { parts: { head, fold, name, sub, chev, hide, segs, ul, btns }, view: null, handlers: {} };
  cards.set(el, state);
  const call = (fn, ...args) => { if (typeof state.handlers[fn] === 'function') state.handlers[fn](...args); };
  fold.addEventListener('click', () => call('fold', state.view));
  hide.addEventListener('click', () => call('hide', state.view));
  ul.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('button.chat-widget-row') : null;
    if (!btn || btn.parentElement?.parentElement !== ul) return;
    const v = state.view;
    if (btn.classList.contains('chat-widget-more')) {
      if (v.moreOpens) call('open', v.moreOpens, v);
      return;
    }
    const i = [...ul.children].indexOf(btn.parentElement);
    const row = v.rows[i];
    if (row && row.opens) call('open', row.opens, v);
  });
  btns.addEventListener('click', (ev) => {
    const b = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!b || b.parentElement !== btns) return;
    const v = state.view;
    const button = (Array.isArray(v.buttons) ? v.buttons : []).find((x) => x && String(x.id ?? '') === b.getAttribute('data-button'));
    if (button) call('press', v, button);
  });
  return el;
}

function paintMark(doc, box, mark, end, file = false) {
  const m = Object.hasOwn(MARK_DOTS, mark) ? MARK_DOTS[mark] : null;
  if (!m) {
    const has = box.firstElementChild && box.firstElementChild.classList.contains('chat-widget-file-ic');
    if (file && !has) box.replaceChildren(icon(doc, 'file', 15, 'ic chat-widget-file-ic'));
    else if (!file && box.firstChild) box.replaceChildren();
    return;
  }
  let dot = box.firstElementChild;
  if (dot && dot.classList.contains('chat-widget-file-ic')) { dot.remove(); dot = null; }
  if (!dot) { dot = doc.createElement('span'); box.append(dot); }
  paintStatusDot(dot, end ? m : { ...m, dotLabel: m.word });
  if (end && !NAMED.has(mark)) dot.setAttribute('aria-hidden', 'true');
}

function paintRowPiece(doc, r, piece) {
  const first = r.firstElementChild;
  let box = first && first.classList.contains('chat-widget-piece') ? first : null;
  const kind = piece && typeof piece === 'object' && PIECE_KINDS.includes(piece.kind) ? piece.kind : '';
  if (kind) {
    if (!box) { box = make(doc, 'span', 'chat-widget-piece'); r.prepend(box); }
    paintPiece(doc, box, piece);
    setAttr(r, 'data-piece', kind);
  } else if (box) {
    paintPiece(doc, box, null);
    box.remove();
  }
  if (!kind && r.hasAttribute('data-piece')) r.removeAttribute('data-piece');
}

function paintRow(doc, li, row) {
  const tag = row.opens ? 'BUTTON' : 'DIV';
  let r = li.firstElementChild;
  if (!r || r.tagName !== tag || r.classList.contains('chat-widget-more')) {
    r = doc.createElement(tag.toLowerCase());
    if (row.opens) r.type = 'button';
    r.append(make(doc, 'span', 'chat-widget-mark'), make(doc, 'span', 'chat-widget-text'), make(doc, 'span', 'chat-widget-end'));
    r.lastChild.append(make(doc, 'span', 'chat-widget-word'));
    if (row.opens) r.lastChild.append(icon(doc, 'chevron', 14));
    li.replaceChildren(r);
  }
  const cls = `${row.opens ? 'row-btn ' : ''}chat-widget-row${row.child ? ' is-child' : ''}`;
  if (r.className !== cls) r.className = cls;
  paintRowPiece(doc, r, row.piece);
  const [box, text, end] = [...r.children].slice(-3);
  const words = String(row.end ?? '');
  const known = Object.hasOwn(MARK_DOTS, row.mark);
  const file = !known && !!row.opens && (!!row.opens.file || !!row.opens.attachment);
  paintMark(doc, box, row.mark, words, file);
  setAttr(r, 'data-mark', known ? String(row.mark) : file ? 'file' : 'none');
  paintText(doc, text, String(row.text ?? ''), file);
  setAttr(text, 'title', String(row.text ?? ''));
  setText(end.firstElementChild, words);
  if (row.opens) setAttr(r, 'aria-label', `Open ${String(row.text ?? '')}`);
}

function paintText(doc, text, t, file) {
  if (file) {
    let [head, tail] = text.children;
    if (text.children.length !== 2 || !head.classList.contains('chat-widget-text-head')) {
      head = make(doc, 'span', 'chat-widget-text-head');
      tail = make(doc, 'span', 'chat-widget-text-tail');
      text.replaceChildren(head, tail);
    }
    const [h, rest] = splitBranchTail(t);
    setText(head, h);
    setText(tail, rest);
  } else if (text.firstElementChild) text.textContent = t;
  else setText(text, t);
}

function paintMore(doc, li, view) {
  const tag = view.moreOpens ? 'BUTTON' : 'DIV';
  let r = li.firstElementChild;
  if (!r || r.tagName !== tag || !r.classList.contains('chat-widget-more')) {
    r = doc.createElement(tag.toLowerCase());
    if (view.moreOpens) r.type = 'button';
    li.replaceChildren(r);
  }
  const cls = `${view.moreOpens ? 'row-btn ' : ''}chat-widget-row chat-widget-more`;
  if (r.className !== cls) r.className = cls;
  setText(r, `+${view.more} more`);
}

function paintButton(doc, box, at, button, primary) {
  const b = box.children[at];
  const cls = primary ? 'btn btn-primary btn-pill btn-accent' : 'btn btn-pill btn-soft';
  if (b.className !== cls) b.className = cls;
  paintButtonFace(doc, b, button);
}

function heroWords(hero) {
  if (!hero) return '';
  if (hero.kind === 'count') return `${hero.done} of ${hero.total}`;
  return `${hero.n} ${hero.n === 1 ? 'file' : 'files'}`;
}

function paintSegs(doc, segs, hero, folded) {
  const list = hero && hero.kind === 'count' && Array.isArray(hero.segs) ? hero.segs : [];
  const show = list.length > 0 && !folded;
  if (segs.hidden !== !show) segs.hidden = !show;
  while (segs.children.length > list.length) segs.lastElementChild.remove();
  while (segs.children.length < list.length) segs.append(make(doc, 'span', 'chat-widget-seg'));
  list.forEach((st, i) => setAttr(segs.children[i], 'data-state', String(st)));
}

export function paintWidget(doc, el, view, handlers) {
  const card = el && cards.has(el) ? el : build(doc);
  const state = cards.get(card);
  state.view = view;
  state.handlers = handlers || {};
  const { head, fold, name, sub, chev, hide, segs, ul, btns } = state.parts;
  const title = String(view.title ?? '');
  const folded = view.folded === true;
  const hero = view.hero && typeof view.hero === 'object' ? view.hero : null;

  setAttr(card, 'data-widget', String(view.id ?? ''));
  setAttr(card, 'aria-label', title);
  flag(card, 'data-folded', folded);
  if (hero) setAttr(card, 'data-hero', hero.kind === 'count' ? 'count' : 'files');
  else if (card.hasAttribute('data-hero')) card.removeAttribute('data-hero');
  setText(name, title);
  setAttr(name, 'title', title);
  const subText = String(heroWords(hero) || view.sub || '');
  if (subText) {
    setText(sub, subText);
    if (sub.parentNode !== fold) fold.insertBefore(sub, chev);
  } else if (sub.parentNode) sub.remove();
  paintSegs(doc, segs, hero, folded);
  setAttr(hide, 'aria-label', `Hide ${title}`);
  if (view.hideable === false) { if (hide.parentNode) hide.remove(); }
  else if (hide.parentNode !== head) head.append(hide);
  setAttr(fold, 'aria-expanded', folded ? 'false' : 'true');
  if (ul.hidden !== folded) ul.hidden = folded;

  const rows = Array.isArray(view.rows) ? view.rows : [];
  const want = rows.length + (view.more > 0 ? 1 : 0);
  while (ul.children.length > want) ul.lastElementChild.remove();
  while (ul.children.length < want) ul.append(doc.createElement('li'));
  rows.forEach((row, i) => paintRow(doc, ul.children[i], row));
  if (view.more > 0) paintMore(doc, ul.children[rows.length], view);

  const buttons = Array.isArray(view.buttons) ? view.buttons.filter(Boolean) : [];
  flag(card, 'data-btns', buttons.length > 0);
  while (btns.children.length > buttons.length) btns.firstElementChild.remove();
  while (btns.children.length < buttons.length) { const b = make(doc, 'button'); b.type = 'button'; btns.prepend(b); }
  buttons.forEach((b, i) => paintButton(doc, btns, buttons.length - 1 - i, b, i === 0));
  if (buttons.length && btns.parentNode !== card) card.append(btns);
  else if (!buttons.length && btns.parentNode) btns.remove();
  return card;
}
