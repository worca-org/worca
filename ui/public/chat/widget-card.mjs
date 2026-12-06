// ui/public/chat/widget-card.mjs — one widget card on screen (plan 02 C5, README S26): the head (an h3 holding the fold
// button, and a quiet × that hides), then the rows. It paints a view of src/shared/chat-widgets/view.mjs and nothing
// else: no network, no panel. Every text goes in through textContent. A repaint updates the same nodes in place, so
// the focus and the ids stay. Then the buttons (C12): a button that cannot be pressed (held by its card, or its press in
// flight) is `aria-disabled`, never `disabled`, so the focus is never dropped (Δ2); its click still reaches `press`,
// and the column's guard refuses it. A written row's picture (chat flow C20: cells, ring, changes, clock) is painted by
// widget-pieces.mjs into a box that is the row's first part, so it comes before the row's label.
import { paintStatusDot, DONE_CHECK } from '../status-dot.mjs';
import { paintPiece, PIECE_KINDS } from './widget-pieces.mjs';
import { icon } from '../icons.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';

/** A view row's mark → the shared status dot's model. RUN_STATES entries hold no `state`; paintStatusDot writes
 *  `data-state` from it, so each carries its own (as ask-command-card.mjs does). Exported: the run sequence's stop card
 *  (chat/sequence-stop-card.mjs) paints its stateMark mark with the same dots (plan 04 C9). */
export const MARK_DOTS = Object.freeze({
  done: DONE_CHECK,
  work: Object.freeze({ ...RUN_STATES.working, state: 'working' }),
  ask: Object.freeze({ ...RUN_STATES['needs-you'], state: 'needs-you' }),
  wait: Object.freeze({ ...RUN_STATES.waiting, state: 'waiting' }),
  failed: Object.freeze({ ...RUN_STATES.failed, state: 'failed' }),
  // Chat flow C9: a plan not yet planned, the dot's dashed ring (`.status-dot.is-todo`).
  todo: Object.freeze({ word: 'Not started', dot: 'todo', pulse: false, symbol: null, state: 'todo' }),
});
/** A button's words per state (C12); `ready` reads the button's own label. */
const HELD_LABELS = Object.freeze({ waiting: 'Waiting for your answer', starting: 'Starting…', scheduled: 'Scheduled' });
/** What a widget button reads: the card's and the chip's (widgets-column.mjs) one wording. */
export function buttonLabel(button) {
  const b = button || {};
  return Object.hasOwn(HELD_LABELS, b.state) ? HELD_LABELS[b.state] : String(b.label ?? '');
}
/** Pressable: ready and no press of it in flight (`busy`, the column's guard). */
export const buttonPressable = (button) => !!button && (button.state || 'ready') === 'ready' && !button.busy;

/** Marks that keep their spoken name even with an end word beside them. */
const NAMED = new Set(['ask', 'failed']);

let idSeq = 0;
/** el → { parts, view, handlers }: the nodes of a card this module built, and what its listeners answer with. */
const cards = new WeakMap();

function make(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
/** Writes only a change, so an equal repaint leaves the text node alone. */
function setText(n, text) {
  const t = String(text ?? '');
  if (n.textContent !== t) n.textContent = t;
}
function setAttr(n, name, value) {
  if (n.getAttribute(name) !== value) n.setAttribute(name, value);
}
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
  fold.append(name);
  h3.append(fold);
  const hide = make(doc, 'button', 'btn btn-sm btn-quiet btn-icon chat-widget-hide');
  hide.type = 'button';
  hide.title = 'Hide';
  hide.append(icon(doc, 'x', 14));
  head.append(h3, hide);
  const ul = make(doc, 'ul', 'chat-widget-rows');
  ul.id = `cwg-${n}-r`;
  el.append(head, ul);
  const btns = make(doc, 'div', 'chat-widget-btns');   // appended while the view has buttons

  const state = { parts: { head, fold, name, sub, hide, ul, btns }, view: null, handlers: {} };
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
    const button = (Array.isArray(v.buttons) ? v.buttons : [])[[...btns.children].indexOf(b)];
    if (button) call('press', v, button);
  });
  return el;
}

/** The mark box: the shared dot for a known mark, else empty. */
function paintMark(doc, box, mark, end) {
  const m = Object.hasOwn(MARK_DOTS, mark) ? MARK_DOTS[mark] : null;
  if (!m) {
    if (box.firstChild) box.replaceChildren();
    return;
  }
  let dot = box.firstElementChild;
  if (!dot) { dot = doc.createElement('span'); box.append(dot); }
  paintStatusDot(dot, end ? m : { ...m, dotLabel: m.word });
  // paintStatusDot names every mark with a symbol; with an end word beside it only ask and failed keep the name.
  if (end && !NAMED.has(mark)) dot.setAttribute('aria-hidden', 'true');
}

/** The row's piece box (C20): first, before the mark, the label and the end; gone with the piece. */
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

/** One row's element, built or kept: a button when it opens something, else a div. */
function paintRow(doc, li, row) {
  const tag = row.opens ? 'BUTTON' : 'DIV';
  let r = li.firstElementChild;
  if (!r || r.tagName !== tag || r.classList.contains('chat-widget-more')) {
    r = doc.createElement(tag.toLowerCase());
    if (row.opens) r.type = 'button';
    r.append(make(doc, 'span', 'chat-widget-mark'), make(doc, 'span', 'chat-widget-text'), make(doc, 'span', 'chat-widget-end'));
    // The end word has its own span: textContent on the end span would wipe the chevron's glyph.
    r.lastChild.append(make(doc, 'span', 'chat-widget-word'));
    if (row.opens) r.lastChild.append(icon(doc, 'chevron', 14));
    li.replaceChildren(r);
  }
  const cls = `${row.opens ? 'row-btn ' : ''}chat-widget-row${row.child ? ' is-child' : ''}`;
  if (r.className !== cls) r.className = cls;
  paintRowPiece(doc, r, row.piece);
  // The mark, the label and the end are always the row's last three parts.
  const [box, text, end] = [...r.children].slice(-3);
  const words = String(row.end ?? '');
  paintMark(doc, box, row.mark, words);
  setText(text, row.text);
  setText(end.firstElementChild, words);
  if (row.opens) setAttr(r, 'aria-label', `Open ${String(row.text ?? '')}`);
}

/** The last "+N more" row: a button that opens `moreOpens`, or a div when there is nothing to open. */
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

/** One widget button, built or kept: the first is the card's primary (C12), the class kept in every state. */
function paintButton(doc, box, i, button) {
  let b = box.children[i];
  if (!b) { b = make(doc, 'button'); b.type = 'button'; box.append(b); }
  const cls = i === 0 ? 'btn btn-primary btn-block' : 'btn btn-block';
  if (b.className !== cls) b.className = cls;
  setAttr(b, 'data-button', String(button.id ?? ''));
  setText(b, buttonLabel(button));
  if (buttonPressable(button)) {
    if (b.hasAttribute('aria-disabled')) b.removeAttribute('aria-disabled');
  } else setAttr(b, 'aria-disabled', 'true');
  if (button.busy) setAttr(b, 'aria-busy', 'true');
  else if (b.hasAttribute('aria-busy')) b.removeAttribute('aria-busy');
}

/**
 * Paint one widget card.
 * @param {Document} doc
 * @param {HTMLElement|null} el  a card this function returned before (repainted in place), or null for a new one
 * @param {{ id, title, sub, folded, rows: Array<{ mark, text, end, child, opens, piece? }>, more, moreOpens,
 *   buttons?: Array<{ id, label, state, busy? }>, hideable? }} view  `busy` is the column's: a press of that button is in
 *   flight; `hideable: false`: no × (a card Worca draws itself, a growing sequence's Plans card, leaves with its group)
 * @param {{ open?(target, view), fold?(view), hide?(view), press?(view, button) }} handlers
 * @returns {HTMLElement} the `section`
 */
export function paintWidget(doc, el, view, handlers) {
  const card = el && cards.has(el) ? el : build(doc);
  const state = cards.get(card);
  state.view = view;
  state.handlers = handlers || {};
  const { head, fold, name, sub, hide, ul, btns } = state.parts;
  const title = String(view.title ?? '');

  setAttr(card, 'data-widget', String(view.id ?? ''));
  setAttr(card, 'aria-label', title);
  flag(card, 'data-folded', view.folded === true);
  setText(name, title);
  if (view.sub) {
    setText(sub, view.sub);
    if (sub.parentNode !== fold) fold.append(sub);
  } else if (sub.parentNode) sub.remove();
  setAttr(hide, 'aria-label', `Hide ${title}`);
  if (view.hideable === false) { if (hide.parentNode) hide.remove(); }
  else if (hide.parentNode !== head) head.append(hide);
  setAttr(fold, 'aria-expanded', view.folded === true ? 'false' : 'true');
  if (ul.hidden !== (view.folded === true)) ul.hidden = view.folded === true;

  const rows = Array.isArray(view.rows) ? view.rows : [];
  const want = rows.length + (view.more > 0 ? 1 : 0);
  while (ul.children.length > want) ul.lastElementChild.remove();
  while (ul.children.length < want) ul.append(doc.createElement('li'));
  rows.forEach((row, i) => paintRow(doc, ul.children[i], row));
  if (view.more > 0) paintMore(doc, ul.children[rows.length], view);

  // The buttons stay drawn while the card is folded (W39).
  const buttons = Array.isArray(view.buttons) ? view.buttons.filter(Boolean) : [];
  flag(card, 'data-btns', buttons.length > 0);
  while (btns.children.length > buttons.length) btns.lastElementChild.remove();
  buttons.forEach((b, i) => paintButton(doc, btns, i, b));
  if (buttons.length && btns.parentNode !== card) card.append(btns);
  else if (!buttons.length && btns.parentNode) btns.remove();
  return card;
}
