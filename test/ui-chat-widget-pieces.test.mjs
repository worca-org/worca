// test/ui-chat-widget-pieces.test.mjs — the four pictures a chat-written widget row can carry (chat flow plan C20, D21):
// cells, ring, changes and clock. jsdom, `paintPiece` alone and through `paintWidget`; the clock's own tick on mocked
// timers. The view is built by hand in widgetView's shape (src/shared/chat-widgets/view.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { paintPiece, clockText } from '../ui/public/chat/widget-pieces.mjs';
import { paintWidget } from '../ui/public/chat/widget-card.mjs';
import { cssRules } from './helpers/css-rules.mjs';

const fresh = () => new JSDOM('<!doctype html><body></body>').window.document;
const host = (doc) => {
  const el = doc.createElement('span');
  el.className = 'chat-widget-piece';
  doc.body.append(el);
  return el;
};
const AT = Date.parse('2026-12-05T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

test('pieces: cells, one per item, each with its state, named by what is done', () => {
  const doc = fresh();
  const el = host(doc);
  paintPiece(doc, el, { kind: 'cells', cells: ['done', 'done', 'done', 'work', 'work', 'failed', 'wait', 'wait'] });
  const box = el.querySelector(':scope > span.chat-cells');
  assert.ok(box, 'the run card\'s cells (C12)');
  assert.equal(el.children.length, 1);
  assert.equal(box.getAttribute('role'), 'img');
  assert.equal(box.getAttribute('aria-label'), '3 of 8 done, 2 working, 1 failed');
  const cells = [...box.children];
  assert.ok(cells.every((c) => c.tagName === 'SPAN' && c.className === 'chat-cell'));
  assert.deepEqual(cells.map((c) => c.dataset.state), ['done', 'done', 'done', 'work', 'work', 'failed', 'wait', 'wait']);
  const first = cells[0];
  paintPiece(doc, el, { kind: 'cells', cells: ['done', 'done'] });
  assert.equal(box.children.length, 2, 'cells that went are removed');
  assert.equal(box.children[0], first, 'a cell that stays is the same node');
  assert.equal(box.getAttribute('aria-label'), '2 of 2 done');
  paintPiece(doc, el, { kind: 'cells', cells: ['wait', 'wait', 'wait'] });
  assert.equal(box.getAttribute('aria-label'), '0 of 3 done');
});

test('pieces: the ring is an inline svg named "6 of 8" with "6/8" inside, its arc in proportion', () => {
  const doc = fresh();
  const el = host(doc);
  paintPiece(doc, el, { kind: 'ring', done: 6, total: 8 });
  const svg = el.querySelector(':scope > svg');
  assert.ok(svg);
  assert.equal(svg.getAttribute('class'), 'chat-piece-ring');
  assert.equal(svg.getAttribute('role'), 'img');
  assert.equal(svg.getAttribute('aria-label'), '6 of 8');
  assert.deepEqual(['width', 'height', 'viewBox'].map((a) => svg.getAttribute(a)), ['64', '64', '0 0 64 64']);
  const [trk, arc] = svg.querySelectorAll('circle');
  assert.equal(trk.getAttribute('class'), 'trk');
  assert.equal(arc.getAttribute('class'), 'arc');
  for (const c of [trk, arc]) assert.deepEqual(['cx', 'cy', 'r'].map((a) => c.getAttribute(a)), ['32', '32', '26']);
  const circ = 2 * Math.PI * 26;
  assert.equal(arc.getAttribute('stroke-dasharray'), `${(0.75 * circ).toFixed(2)} ${circ.toFixed(2)}`);
  assert.equal(arc.getAttribute('transform'), 'rotate(-90 32 32)', 'it starts at the top');
  assert.equal(arc.getAttribute('visibility'), 'visible');
  const text = svg.querySelector('text');
  assert.equal(text.textContent, '6/8');
  assert.equal(text.getAttribute('data-fit'), 'l');
  // Repainted in place; nothing round in CSS (no class has to pass the round rule).
  paintPiece(doc, el, { kind: 'ring', done: 0, total: 12 });
  assert.equal(el.querySelector('svg'), svg, 'the same svg');
  assert.equal(svg.getAttribute('aria-label'), '0 of 12');
  assert.equal(text.textContent, '0/12');
  assert.equal(arc.getAttribute('visibility'), 'hidden', 'nothing done draws no arc (a round cap would draw a dot)');
  paintPiece(doc, el, { kind: 'ring', done: 12, total: 12 });
  assert.equal(arc.getAttribute('stroke-dasharray'), `${circ.toFixed(2)} ${circ.toFixed(2)}`);
  paintPiece(doc, el, { kind: 'ring', done: 120, total: 250 });
  assert.equal(text.getAttribute('data-fit'), 's', 'a long count takes the small size');
  assert.equal(text.getAttribute('textLength'), '46', '…and is held inside the ring');
  paintPiece(doc, el, { kind: 'ring', done: 12, total: 24 });
  assert.equal(text.getAttribute('data-fit'), 'm');
  assert.equal(text.hasAttribute('textLength'), false);
});

test('pieces: changes, +added in green ink and −removed in red ink, files at the right, a two-part bar under them', () => {
  const doc = fresh();
  const el = host(doc);
  paintPiece(doc, el, { kind: 'changes', added: 822, removed: 120, files: 14 });
  const [nums, bar] = el.children;
  assert.equal(nums.className, 'chat-piece-nums');
  assert.equal(bar.className, 'chat-piece-bar');
  assert.deepEqual([...nums.children].map((n) => [n.className, n.textContent]),
    [['chat-piece-add', '+822'], ['chat-piece-del', '−120'], ['chat-piece-files', '14 files']]);
  assert.equal(nums.querySelector('.chat-piece-files').hidden, false);
  assert.equal(bar.getAttribute('aria-hidden'), 'true', 'the bar says nothing the numbers do not');
  const [add, del] = bar.children;
  assert.deepEqual([add.className, del.className], ['chat-piece-bar-add', 'chat-piece-bar-del']);
  assert.deepEqual([add.style.flexGrow, del.style.flexGrow], ['822', '120'], 'in the same proportion');
  assert.deepEqual([add.hidden, del.hidden, bar.hasAttribute('data-empty')], [false, false, false]);
  paintPiece(doc, el, { kind: 'changes', added: 12345, removed: 0, files: 1 });
  assert.equal(el.children[0], nums, 'repainted in place');
  assert.deepEqual([...nums.children].map((n) => n.textContent), ['+12,345', '−0', '1 file']);
  assert.deepEqual([add.hidden, del.hidden], [false, true], 'a part with nothing in it is not drawn');
  paintPiece(doc, el, { kind: 'changes', added: 0, removed: 0, files: null });
  assert.equal(nums.querySelector('.chat-piece-files').hidden, true, 'no files: no files word');
  assert.deepEqual([add.hidden, del.hidden, bar.hasAttribute('data-empty')], [true, true, true], 'nothing changed: the empty track');
});

test('pieces: the clock says the time since, or until; until stops at 0:00', () => {
  const since = (ms) => clockText({ kind: 'clock', since: iso(AT) }, AT + ms);
  assert.equal(since(0), '0:00');
  assert.equal(since(200_000), '3:20');
  assert.equal(since(59 * 60_000 + 59_000), '59:59');
  assert.equal(since(72 * 60_000), '1h 12m', 'an hour or more: the run card\'s words (C12)');
  assert.equal(since(-5000), '0:00', 'a time still to come reads 0:00, never a minus');
  const until = (ms) => clockText({ kind: 'clock', until: iso(AT) }, AT - ms);
  assert.equal(until(200_000), '3:20');
  assert.equal(until(134 * 60_000), '2h 14m');
  assert.equal(until(500), '0:01', 'counts down to the second it is due');
  assert.equal(until(0), '0:00');
  assert.equal(until(-90_000), '0:00', 'and stops there');
  assert.equal(clockText({ kind: 'clock', since: 'never' }, AT), '');
  assert.equal(clockText(null, AT), '');
});

test('pieces: the clock ticks once a second while shown, and stops when it goes', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: AT });
  const doc = fresh();
  const el = host(doc);
  paintPiece(doc, el, { kind: 'clock', since: iso(AT - 200_000) });
  const time = el.querySelector(':scope > span.chat-piece-clock');
  assert.ok(time);
  assert.equal(time.getAttribute('role'), 'timer');
  assert.equal(time.textContent, '3:20', 'painted at once');
  t.mock.timers.tick(1000);
  assert.equal(time.textContent, '3:21');
  t.mock.timers.tick(1000);
  assert.equal(time.textContent, '3:22');

  const down = host(doc);
  paintPiece(doc, down, { kind: 'clock', until: iso(AT + 2000 + 2000) });
  const left = down.querySelector('.chat-piece-clock');
  assert.equal(left.textContent, '0:02');
  t.mock.timers.tick(1000);
  assert.deepEqual([time.textContent, left.textContent], ['3:23', '0:01'], 'one tick moves every clock');
  t.mock.timers.tick(3000);
  assert.equal(left.textContent, '0:00');
  t.mock.timers.tick(5000);
  assert.equal(left.textContent, '0:00', 'until stops at 0:00');

  // A hidden page or card does not tick (the Chat page is hidden with the .hidden class, a folded card's rows with
  // the hidden attribute); shown again, the next tick catches up.
  doc.body.classList.add('hidden');
  const before = time.textContent;
  t.mock.timers.tick(2000);
  assert.equal(time.textContent, before);
  doc.body.classList.remove('hidden');
  t.mock.timers.tick(1000);
  assert.equal(time.textContent, '3:34');

  // A clock that becomes another piece, or goes, stops ticking; with none left the timer ends.
  paintPiece(doc, down, null);
  assert.equal(down.children.length, 0, 'no piece: the host is empty');
  el.remove();
  t.mock.timers.tick(1000);
  assert.equal(time.textContent, '3:34', 'a removed clock is not painted');
  const again = host(doc);
  paintPiece(doc, again, { kind: 'clock', since: iso(Date.now()) });
  paintPiece(doc, again, { kind: 'ring', done: 1, total: 2 });
  t.mock.timers.tick(1000);
  assert.ok(again.querySelector('svg.chat-piece-ring'), 'the ring took its place');
  assert.equal(again.querySelector('.chat-piece-clock'), null);
});

test('pieces: an unknown or missing piece paints nothing; a new kind replaces the old one', () => {
  const doc = fresh();
  const el = host(doc);
  paintPiece(doc, el, { kind: 'stack', items: [] });
  assert.equal(el.children.length, 0);
  paintPiece(doc, el, { kind: 'cells', cells: ['done'] });
  assert.ok(el.querySelector('.chat-cells'));
  paintPiece(doc, el, { kind: 'changes', added: 1, removed: 1, files: null });
  assert.equal(el.querySelector('.chat-cells'), null);
  assert.ok(el.querySelector('.chat-piece-nums'));
  paintPiece(doc, el, undefined);
  assert.equal(el.children.length, 0);
});

// ---- through paintWidget: the piece is the row's first part ----

const rowOf = (piece, extra = {}) => ({ mark: null, text: 'Tasks', end: '', child: false, opens: null, piece, ...extra });
const view = (rows) => ({ id: 'pics', title: 'Pictures', sub: '', folded: false, rows, more: 0, moreOpens: null, buttons: [] });
const rowsOf = (el) => [...el.querySelectorAll('ul.chat-widget-rows > li > .chat-widget-row')];

test('pieces in a card: the cells come before their label and value; the row says which piece it holds', () => {
  const doc = fresh();
  const el = paintWidget(doc, null, view([rowOf({ kind: 'cells', cells: ['done', 'work'] }, { end: '1 of 2' }), rowOf(null, { text: 'Plain' })]), {});
  const [cells, plain] = rowsOf(el);
  assert.equal(cells.dataset.piece, 'cells');
  const parts = [...cells.children].map((n) => n.className);
  assert.deepEqual(parts, ['chat-widget-piece', 'chat-widget-mark', 'chat-widget-text', 'chat-widget-end']);
  assert.equal(cells.firstElementChild.tagName, 'SPAN', 'a span: a row that opens is a button');
  assert.ok(cells.firstElementChild.querySelector('.chat-cells'));
  assert.ok(cells.querySelector('.chat-cells').compareDocumentPosition(cells.querySelector('.chat-widget-text')) & 4,
    'the label comes after the cells');
  assert.equal(cells.querySelector('.chat-widget-text').textContent, 'Tasks');
  assert.equal(cells.querySelector('.chat-widget-end').textContent, '1 of 2');
  assert.equal(plain.hasAttribute('data-piece'), false);
  assert.equal(plain.querySelector('.chat-widget-piece'), null, 'a row without a piece has no piece box');
});

// ---- the pieces' look (ui/public/chat/chat-widgets.css; tokens only is test/ui-chat-widgets-css.test.mjs's) ----

const RULES = cssRules(readFileSync('ui/public/chat/chat-widgets.css', 'utf8'));
const body = (sel) => {
  const r = RULES.find((x) => x.sel === sel && x.media === '');
  assert.ok(r, sel);
  return r.body;
};

test('pieces: the look is the canvas\'s, one step of the type scale under it, in tokens', () => {
  assert.match(body('.chat-widget-row[data-piece]'), /grid-template-areas:"piece piece piece" "mark text end";/,
    'the piece above the row\'s line');
  assert.match(body('.chat-widget-row[data-piece="ring"]'), /grid-template-areas:"piece mark text end";/, 'the label beside the ring');
  assert.match(body('.chat-widget-row[data-piece="ring"]'), /grid-template-columns:64px auto minmax\(0,1fr\) auto;/);
  assert.match(body('.chat-widget-row[data-piece="ring"] > .chat-widget-mark:empty'), /^display:none;?$/, '16px from the ring, as the canvas');
  assert.match(body('.chat-piece-ring circle'), /stroke-width:7;/);
  assert.match(body('.chat-piece-ring .trk'), /^stroke:var\(--line\);?$/, 'ink on --line');
  assert.match(body('.chat-piece-ring .arc'), /stroke:var\(--ink\);/);
  assert.match(body('.chat-piece-nums'), /font-size:var\(--fs-section\);/, '15px');
  assert.match(body('.chat-piece-ring text'), /font-size:var\(--fs-body\);/, '13px');
  assert.match(body('.chat-piece-files'), /font-size:var\(--fs-caption\);/, '11px');
  assert.match(body('.chat-piece-nums'), /font-weight:600;/);
  assert.match(body('.chat-piece-add'), /^color:var\(--green-ink-strong\);?$/);
  assert.match(body('.chat-piece-del'), /^color:var\(--red-ink-strong\);?$/);
  assert.match(body('.chat-piece-bar'), /height:8px;/);
  assert.match(body('.chat-piece-bar-add'), /^background:var\(--green\);?$/);
  assert.match(body('.chat-piece-bar-del'), /^background:var\(--red\);?$/);
  const clock = body('.chat-piece-clock');
  assert.match(clock, /font-size:var\(--fs-subpage\);/, '18px');
  assert.match(clock, /line-height:24px;/);
  assert.match(clock, /font-weight:600;/);
  assert.match(clock, /font-variant-numeric:tabular-nums;/);
  assert.equal(RULES.some((r) => /chat-piece/.test(r.sel) && /border-radius:50%|--r-pill/.test(r.body)), false, 'nothing round');
});
