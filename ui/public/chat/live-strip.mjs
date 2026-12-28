import { paintStatusDot } from '../status-dot.mjs';
import { clockWords } from './run-card-view.mjs';
import { setText, setAttr, setHidden } from '../dom.mjs';
import { USER_AGENT_ICON } from '../graph/view.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';
import { sanitizeIcon } from '../../../src/shared/graph/manifest.mjs';
import { isObj } from '../../../src/shared/is.mjs';
import { plural } from '../../../src/shared/text.mjs';

export const STRIP_MAX = 3;

const ENDED = new Set(['ready', 'done', 'in-review', 'merged', 'failed', 'stopped']);
const FAMILIES = new Set(['flow', 'violet', 'blue', 'green', 'red', 'peach', 'amber', 'teal', 'pink', 'indigo', 'lime', 'cocoa',
  'slate']);
const TASK_CELL = Object.freeze({ done: 'done', now: 'work', fail: 'failed' });
const HEAD_DOT = Object.freeze({
  'needs-you': { ...RUN_STATES['needs-you'], symbol: null, state: 'needs-you' },
  starting: { ...RUN_STATES.starting, state: 'starting' },
  working: { ...RUN_STATES.working, state: 'working' },
});

const str = (v) => (typeof v === 'string' ? v : '');
const avaSvg = (glyph) => '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + `${sanitizeIcon(glyph) || USER_AGENT_ICON}</svg>`;

const strips = new WeakMap();
const labels = new WeakMap();

function make(doc, tag, cls, parent) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (parent) parent.append(n);
  return n;
}

export function isLive(follow, card) {
  return isObj(follow) && !follow.ended && !(isObj(card) && ENDED.has(card.state));
}

function wordsOf(card) {
  const c = isObj(card) ? card : {};
  const head = [str(c.word), str(c.sub)].filter(Boolean).join(' ');
  const a = Array.isArray(c.agents) && isObj(c.agents[0]) ? c.agents[0] : null;
  const who = a && str(a.name) ? `${str(a.name)}: ${str(a.doing) || 'Working'}` : '';
  return { head, line: [head, who].filter(Boolean).join(' · ') };
}

function cellsOf(card) {
  const line = isObj(card) && isObj(card.line) ? card.line : null;
  if (!line || (isObj(line.chip) && Number(line.chip.n) >= 2)) return null;
  const steps = Array.isArray(line.steps) ? line.steps.filter(isObj) : [];
  const cur = Number.isInteger(line.cur) && line.cur >= 0 ? steps[line.cur] : null;
  const cells = cur && isObj(cur.tasks) && Array.isArray(cur.tasks.cells) ? cur.tasks.cells : null;
  return cells && cells.length ? cells.map((s) => TASK_CELL[s] || 'todo') : null;
}

function roundOf(card) {
  const chip = isObj(card) && isObj(card.line) && isObj(card.line.chip) ? card.line.chip : null;
  const n = chip ? Number(chip.n) : 0;
  return Number.isFinite(n) && n >= 2 ? n : 0;
}

function buildRow(doc, onPress) {
  const btn = make(doc, 'button', 'row-btn chat-live-row');
  btn.type = 'button';
  const ava = make(doc, 'span', 'chat-run-ava', btn);
  ava.setAttribute('aria-hidden', 'true');
  const words = make(doc, 'span', 'chat-live-words', btn);
  const title = make(doc, 'b', 'chat-live-title', words);
  const doing = make(doc, 'span', 'chat-live-doing', words);
  const time = make(doc, 'span', 'chat-live-time', btn);
  const row = { btn, ava, title, doing, time, cells: null, round: null, fam: null, glyph: null, key: null };
  btn.addEventListener('click', () => { if (typeof row.onPress === 'function') row.onPress(row.key, btn); });
  row.onPress = onPress;
  return row;
}

function paintAva(row, card) {
  const a = isObj(card) && Array.isArray(card.agents) && isObj(card.agents[0]) ? card.agents[0] : null;
  const fam = a && FAMILIES.has(a.fam) ? a.fam : 'slate';
  if (row.fam !== fam) {
    if (row.fam) row.ava.classList.remove(`h-${row.fam}`);
    row.ava.classList.add(`h-${fam}`);
    row.fam = fam;
  }
  const glyph = a ? str(a.icon) : '';
  if (row.glyph !== glyph) { row.glyph = glyph; row.ava.innerHTML = avaSvg(glyph); }
}

function paintTrail(doc, row, card) {
  const cells = cellsOf(card);
  const round = cells ? 0 : roundOf(card);
  if (cells) {
    if (!row.cells) { row.cells = make(doc, 'span', 'chat-cells'); row.cells.setAttribute('role', 'img'); }
    if (row.cells.parentNode !== row.btn) row.btn.insertBefore(row.cells, row.time);
    while (row.cells.children.length > cells.length) row.cells.lastElementChild.remove();
    while (row.cells.children.length < cells.length) make(doc, 'span', 'chat-cell', row.cells);
    cells.forEach((s, i) => setAttr(row.cells.children[i], 'data-state', s));
    const done = cells.filter((s) => s === 'done').length;
    setAttr(row.cells, 'aria-label', `${done} of ${cells.length} tasks done`);
  } else if (row.cells && row.cells.parentNode) row.cells.remove();
  if (round) {
    if (!row.round) row.round = make(doc, 'span', 'chat-live-round');
    if (row.round.parentNode !== row.btn) row.btn.insertBefore(row.round, row.time);
    setText(row.round, `round ${round}`);
  } else if (row.round && row.round.parentNode) row.round.remove();
}

export function paintLiveStrip(doc, el, rows, { now = Date.now(), onPress = null } = {}) {
  let st = strips.get(el);
  if (!st) { st = { rows: new Map(), more: null }; strips.set(el, st); }
  const list = (Array.isArray(rows) ? rows : []).filter((r) => isObj(r) && typeof r.key === 'string' && r.key);
  const shown = list.slice(0, STRIP_MAX);
  const keep = new Set(shown.map((r) => r.key));
  for (const [key, row] of st.rows) if (!keep.has(key)) { row.btn.remove(); st.rows.delete(key); }
  const order = [];
  for (const r of shown) {
    let row = st.rows.get(r.key);
    if (!row) { row = buildRow(doc, onPress); st.rows.set(r.key, row); }
    row.key = r.key;
    row.onPress = onPress;
    const title = str(r.title) || 'Run';
    const { head, line } = wordsOf(r.card);
    setAttr(row.btn, 'data-key', r.key);
    setAttr(row.btn, 'aria-label', `${title}${head ? `, ${head}` : ''}, open its card`);
    paintAva(row, r.card);
    setText(row.title, title);
    setText(row.doing, line);
    setHidden(row.doing, !line);
    paintTrail(doc, row, r.card);
    const clock = isObj(r.card) ? r.card.clock : null;
    setText(row.time, clockWords(clock, { now }));
    setHidden(row.time, !clock);
    order.push(row.btn);
  }
  placeInOrder(el, order, doc.activeElement);
  const extra = list.length - shown.length;
  if (extra > 0) {
    if (!st.more) st.more = make(doc, 'span', 'chat-live-more');
    setText(st.more, `+${extra} more`);
    if (st.more.parentNode !== el || el.lastElementChild !== st.more) el.append(st.more);
  } else if (st.more && st.more.parentNode) st.more.remove();
}

function placeInOrder(el, order, focused) {
  const pin = order.indexOf(focused);
  if (pin < 0) {
    let prev = null;
    for (const n of order) {
      const at = prev ? prev.nextSibling : el.firstChild;
      if (at !== n) el.insertBefore(n, at);
      prev = n;
    }
    return;
  }
  for (let i = pin - 1; i >= 0; i -= 1) if (order[i].nextSibling !== order[i + 1]) el.insertBefore(order[i], order[i + 1]);
  let prev = focused;
  for (const n of order.slice(pin + 1)) {
    if (prev.nextSibling !== n) el.insertBefore(n, prev.nextSibling);
    prev = n;
  }
}

export function clearLiveStrip(el) {
  if (!el) return;
  strips.delete(el);
  el.replaceChildren();
}

export function headLiveOf(entries) {
  const cards = (Array.isArray(entries) ? entries : []).filter((e) => isObj(e) && isLive(e.follow, e.card)).map((e) => e.card);
  if (!cards.length) return null;
  const stateOf = (c) => (isObj(c) ? str(c.state) : 'starting');
  const needs = cards.filter((c) => stateOf(c) === 'needs-you').length;
  if (needs) return { kind: 'needs-you', text: `${plural(needs, 'run needs', 'runs need')} you` };
  const starting = cards.filter((c) => stateOf(c) === 'starting').length;
  if (starting) return { kind: 'starting', text: `${plural(starting, 'run')} starting` };
  const agents = cards.reduce((n, c) => n + (isObj(c) && Number.isFinite(c.agentCount) && c.agentCount > 0 ? c.agentCount : 0), 0);
  return { kind: 'working', text: `${plural(cards.length, 'run')} · ${plural(agents, 'agent')} working` };
}

export function paintHeadLive(doc, el, head) {
  if (!el) return;
  let st = labels.get(el);
  if (!head) { setHidden(el, true); return; }
  if (!st) {
    const dot = make(doc, 'span', 'status-dot');
    const text = make(doc, 'span', 'chat-head-live-text');
    el.replaceChildren(dot, text);
    st = { dot, text, kind: null };
    labels.set(el, st);
  }
  if (st.kind !== head.kind && Object.hasOwn(HEAD_DOT, head.kind)) {
    st.kind = head.kind;
    paintStatusDot(st.dot, HEAD_DOT[head.kind]);
    st.dot.removeAttribute('role');
    st.dot.removeAttribute('aria-label');
    st.dot.setAttribute('aria-hidden', 'true');
  }
  setText(st.text, head.text);
  setHidden(el, false);
}

export function clearHeadLive(el) {
  if (!el) return;
  labels.delete(el);
  el.replaceChildren();
  el.hidden = true;
}
