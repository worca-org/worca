import { clockWords } from './run-card-view.mjs';
import { h as make, svg, setText, setAttr, setHidden } from '../dom.mjs';

export const PIECE_KINDS = Object.freeze(['cells', 'ring', 'changes', 'clock']);
const KINDS = new Set(PIECE_KINDS);
const RING_SIZE = 168;
const RING_R = 67;
const RING_C = 2 * Math.PI * RING_R;
const RING_TEXT_MAX = 108;
const CLOCK_FIT_MAX = 5;
const TICK_MS = 1000;
export const MINUS = '−';

const hosts = new WeakMap();
const clocks = new Set();
let timer = null;

export const grouped = (n) => Number(n).toLocaleString('en-US');

export function clockText(piece, now = Date.now()) {
  if (!piece || piece.kind !== 'clock') return '';
  if (typeof piece.since === 'string') {
    const at = Date.parse(piece.since);
    return Number.isFinite(at) ? clockWords({ ms: 0, since: at }, { now }) : '';
  }
  const at = typeof piece.until === 'string' ? Date.parse(piece.until) : NaN;
  if (!Number.isFinite(at)) return '';
  const left = Math.max(0, at - now);
  return clockWords({ ms: Math.ceil(left / 1000) * 1000, since: null }, { now });
}

function buildCells(doc) {
  const figure = make(doc, 'span', 'chat-piece-figure');
  figure.setAttribute('aria-hidden', 'true');
  const num = make(doc, 'span', 'chat-piece-num');
  const of = make(doc, 'span', 'chat-piece-of');
  figure.append(num, of);
  const box = make(doc, 'span', 'chat-cells');
  box.setAttribute('role', 'img');
  return { nodes: [figure, box], box, num, of };
}
function cellsName(cells) {
  const n = (s) => cells.filter((c) => c === s).length;
  const work = n('work');
  const failed = n('failed');
  return `${n('done')} of ${cells.length} done${work ? `, ${work} working` : ''}${failed ? `, ${failed} failed` : ''}`;
}
function paintCells(doc, { box, num, of }, piece) {
  const cells = Array.isArray(piece.cells) ? piece.cells : [];
  setText(num, String(cells.filter((c) => c === 'done').length));
  setText(of, `/${cells.length}`);
  while (box.children.length > cells.length) box.lastElementChild.remove();
  while (box.children.length < cells.length) box.append(make(doc, 'span', 'chat-cell'));
  cells.forEach((c, i) => setAttr(box.children[i], 'data-state', String(c)));
  setAttr(box, 'aria-label', cellsName(cells));
}

function buildRing(doc) {
  const mid = String(RING_SIZE / 2);
  const ring = svg(doc, 'svg', { class: 'chat-piece-ring', width: String(RING_SIZE), height: String(RING_SIZE),
    viewBox: `0 0 ${RING_SIZE} ${RING_SIZE}`, role: 'img' });
  const trk = svg(doc, 'circle', { class: 'trk', cx: mid, cy: mid, r: String(RING_R) });
  const arc = svg(doc, 'circle', { class: 'arc', cx: mid, cy: mid, r: String(RING_R), transform: `rotate(-90 ${mid} ${mid})` });
  const text = svg(doc, 'text', { x: mid, y: mid, 'text-anchor': 'middle', 'dominant-baseline': 'central' });
  ring.append(trk, arc, text);
  return { nodes: [ring], ring, arc, text };
}
function paintRing(doc, { ring, arc, text }, piece) {
  const done = Number(piece.done) || 0;
  const total = Number(piece.total) || 0;
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  setAttr(ring, 'aria-label', `${done} of ${total}`);
  setAttr(arc, 'stroke-dasharray', `${(ratio * RING_C).toFixed(2)} ${RING_C.toFixed(2)}`);
  setAttr(arc, 'visibility', ratio > 0 ? 'visible' : 'hidden');
  const words = `${done}/${total}`;
  setText(text, words);
  const fit = words.length <= 5 ? 'l' : words.length <= 7 ? 'm' : 's';
  setAttr(text, 'data-fit', fit);
  if (fit === 's') {
    setAttr(text, 'textLength', String(RING_TEXT_MAX));
    setAttr(text, 'lengthAdjust', 'spacingAndGlyphs');
  } else {
    if (text.hasAttribute('textLength')) text.removeAttribute('textLength');
    if (text.hasAttribute('lengthAdjust')) text.removeAttribute('lengthAdjust');
  }
}

function buildChanges(doc) {
  const nums = make(doc, 'span', 'chat-piece-nums');
  const add = make(doc, 'span', 'chat-piece-add');
  const del = make(doc, 'span', 'chat-piece-del');
  nums.append(add, del);
  const bar = make(doc, 'span', 'chat-piece-bar');
  bar.setAttribute('aria-hidden', 'true');
  const barAdd = make(doc, 'span', 'chat-piece-bar-add');
  const barDel = make(doc, 'span', 'chat-piece-bar-del');
  bar.append(barAdd, barDel);
  const files = make(doc, 'span', 'chat-piece-files');
  return { nodes: [nums, bar, files], add, del, files, bar, barAdd, barDel };
}
function paintChanges(doc, p, piece) {
  const added = Number(piece.added) || 0;
  const removed = Number(piece.removed) || 0;
  setText(p.add, `+${grouped(added)}`);
  setText(p.del, `${MINUS}${grouped(removed)}`);
  const files = Number.isSafeInteger(piece.files) && piece.files >= 0 ? piece.files : null;
  setText(p.files, files === null ? '' : `${grouped(files)} ${files === 1 ? 'file' : 'files'}`);
  setHidden(p.files, files === null);
  if (p.barAdd.style.flexGrow !== String(added)) p.barAdd.style.flexGrow = String(added);
  if (p.barDel.style.flexGrow !== String(removed)) p.barDel.style.flexGrow = String(removed);
  setHidden(p.barAdd, added === 0);
  setHidden(p.barDel, removed === 0);
  const empty = added === 0 && removed === 0;
  if (empty !== p.bar.hasAttribute('data-empty')) p.bar.toggleAttribute('data-empty', empty);
}

function buildClock(doc) {
  const time = make(doc, 'span', 'chat-piece-clock');
  time.setAttribute('role', 'timer');
  return { nodes: [time], time };
}
function setClock(time, words) {
  setText(time, words);
  setAttr(time, 'data-fit', words.length <= CLOCK_FIT_MAX ? 'l' : 'm');
}
function paintClock(doc, { time }, piece) {
  setClock(time, clockText(piece));
}

const BUILD = { cells: buildCells, ring: buildRing, changes: buildChanges, clock: buildClock };
const PAINT = { cells: paintCells, ring: paintRing, changes: paintChanges, clock: paintClock };

const hiddenNow = (el) => !!el.closest('.hidden, [hidden]');

function tick() {
  const now = Date.now();
  for (const el of clocks) {
    const st = hosts.get(el);
    if (!st || st.kind !== 'clock' || !el.isConnected) { clocks.delete(el); continue; }
    if (!hiddenNow(el)) setClock(st.parts.time, clockText(st.piece, now));
  }
  if (!clocks.size) stopTick();
}
function startTick() {
  if (timer !== null) return;
  timer = setInterval(tick, TICK_MS);
  // Why: A browser's timer id is a plain number: an unchecked unref() would break every clock there.
  if (timer && typeof timer.unref === 'function') timer.unref();
}
function stopTick() {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
function untrack(el) {
  if (clocks.delete(el) && !clocks.size) stopTick();
}

export function paintPiece(doc, el, piece) {
  if (!el) return el;
  const kind = piece && typeof piece === 'object' && KINDS.has(piece.kind) ? piece.kind : null;
  let st = hosts.get(el);
  if (!kind) {
    if (st) hosts.delete(el);
    if (el.firstChild) el.replaceChildren();
    untrack(el);
    return el;
  }
  if (!st || st.kind !== kind) {
    st = { kind, parts: BUILD[kind](doc), piece };
    hosts.set(el, st);
    el.replaceChildren(...st.parts.nodes);
  }
  st.piece = piece;
  PAINT[kind](doc, st.parts, piece);
  if (kind === 'clock') {
    clocks.add(el);
    startTick();
  } else untrack(el);
  return el;
}
