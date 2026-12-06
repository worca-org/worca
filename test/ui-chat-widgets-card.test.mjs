// test/ui-chat-widgets-card.test.mjs — one widget card on screen (plan 02 C5, 02-2a1; buttons come in 02-4). jsdom,
// `paintWidget` alone: the view is built by hand in widgetView's shape (src/shared/chat-widgets/view.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { paintWidget } from '../ui/public/chat/widget-card.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;

const fileRow = (text, mark = null, end = '') => ({ mark, text, end, child: false, opens: { file: { run: 'p_1', path: `${text}.md` } } });
const plans = (extra = {}) => ({
  id: 'plans',
  title: 'Plans',
  sub: '4 files',
  folded: false,
  rows: ['Roles and permissions', 'Audit trail', 'Search', 'Exports'].map((t) => fileRow(t, 'done')),
  more: 0,
  moreOpens: null,
  buttons: [],
  ...extra,
});
const calls = () => {
  const log = [];
  return {
    log,
    handlers: {
      open: (target, view) => log.push(['open', target, view.id]),
      fold: (view) => log.push(['fold', view.id]),
      hide: (view) => log.push(['hide', view.id]),
      press: (view, button) => log.push(['press', view.id, button]),
    },
  };
};
const rowsOf = (el) => [...el.querySelectorAll('ul.chat-widget-rows > li > .chat-widget-row')];

test('card: the DOM of a Plans card', () => {
  const { log, handlers } = calls();
  const el = paintWidget(doc, null, plans(), handlers);
  assert.equal(el.tagName, 'SECTION');
  assert.ok(el.classList.contains('chat-widget'));
  assert.equal(el.dataset.widget, 'plans');
  assert.equal(el.getAttribute('aria-label'), 'Plans');
  assert.equal(el.hasAttribute('data-folded'), false);
  assert.equal(el.hasAttribute('data-btns'), false, 'no buttons in 02-2a1');
  assert.equal(el.hasAttribute('data-enter'), false, 'data-enter is the column\'s (C8)');

  const fold = el.querySelector('.chat-widget-head > h3.chat-widget-title > button.chat-widget-fold');
  assert.ok(fold, 'the head is an h3 holding one button');
  assert.equal(fold.type, 'button');
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  const ul = el.querySelector('ul.chat-widget-rows');
  assert.ok(ul.id && fold.getAttribute('aria-controls') === ul.id, 'the fold controls the rows');
  assert.ok(fold.id && fold.id !== ul.id);
  assert.equal(fold.querySelector('.chat-widget-name').textContent, 'Plans');
  assert.equal(fold.querySelector('.chat-widget-sub').textContent, '4 files');
  assert.equal(el.querySelectorAll('button button').length, 0, 'never a button inside a button');

  const hide = el.querySelector('.chat-widget-head > button.chat-widget-hide');
  assert.equal(hide.className, 'btn btn-sm btn-quiet btn-icon chat-widget-hide');
  assert.equal(hide.getAttribute('aria-label'), 'Hide Plans');
  assert.equal(hide.title, 'Hide');
  assert.ok(hide.querySelector('svg'), 'the × icon');
  assert.equal(hide.querySelector('.ic').style.width, '14px');

  const rows = rowsOf(el);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-label')),
    ['Open Roles and permissions', 'Open Audit trail', 'Open Search', 'Open Exports']);
  for (const r of rows) {
    assert.equal(r.tagName, 'BUTTON');
    assert.equal(r.type, 'button');
    assert.ok(r.classList.contains('row-btn') && r.classList.contains('chat-widget-row'));
    assert.ok(r.querySelector('.chat-widget-end .ic svg'), 'a chevron after the end text');
    assert.equal(r.querySelector('.chat-widget-end .ic').style.width, '14px');
  }
  assert.equal(rows[0].querySelector('.chat-widget-text').textContent, 'Roles and permissions');

  rows[1].click();
  fold.click();
  hide.click();
  assert.deepEqual(log, [
    ['open', { file: { run: 'p_1', path: 'Audit trail.md' } }, 'plans'],
    ['fold', 'plans'],
    ['hide', 'plans'],
  ]);

  const bare = paintWidget(doc, null, plans({ sub: '' }), handlers);
  assert.equal(bare.querySelector('.chat-widget-sub'), null, 'no sub-line span when sub is ""');
  const other = paintWidget(doc, null, plans({ id: 'other' }), handlers);
  assert.notEqual(other.querySelector('.chat-widget-fold').id, fold.id, 'each card its own ids');
  assert.notEqual(other.querySelector('.chat-widget-rows').id, ul.id);
});

test('card: a row without opens is a div; no mark keeps an empty box', () => {
  const view = plans({ rows: [{ mark: null, text: 'Split', end: '…', child: false, opens: null }] });
  const el = paintWidget(doc, null, view, calls().handlers);
  const [row] = rowsOf(el);
  assert.equal(row.tagName, 'DIV');
  assert.ok(row.classList.contains('chat-widget-row'));
  assert.equal(row.classList.contains('row-btn'), false);
  assert.equal(row.hasAttribute('aria-label'), false);
  const box = row.querySelector('.chat-widget-mark');
  assert.ok(box, 'the box stays');
  assert.equal(box.children.length, 0, 'empty');
  assert.equal(row.querySelector('.chat-widget-end').textContent, '…');
  assert.equal(row.querySelector('.chat-widget-end svg'), null, 'no chevron on a row that opens nothing');
});

test('card: marks are the shared dot', () => {
  const marks = ['done', 'work', 'ask', 'wait', 'failed', 'todo'];
  const withWord = plans({ rows: marks.map((m) => ({ mark: m, text: m, end: '2 of 3', child: false, opens: null })) });
  const noWord = plans({ rows: marks.map((m) => ({ mark: m, text: m, end: '', child: false, opens: null })) });
  const dots = (view) => rowsOf(paintWidget(doc, null, view, calls().handlers))
    .map((r) => r.querySelector('.chat-widget-mark > .status-dot'));

  const a = dots(withWord);
  assert.ok(a.every(Boolean), 'every mark is a status dot inside the box');
  assert.ok(a[0].classList.contains('is-done-check'));
  assert.ok(a[1].classList.contains('is-peach') && a[1].classList.contains('is-pulse'));
  assert.ok(a[2].classList.contains('is-amber') && a[2].classList.contains('has-sym'));
  assert.ok(a[3].classList.contains('is-grey-ring'));
  assert.ok(a[4].classList.contains('is-red') && a[4].classList.contains('has-sym'));
  assert.ok(a[5].classList.contains('is-todo') && !a[5].classList.contains('has-sym'), 'chat flow C9: todo is the dashed ring');
  assert.deepEqual(a.map((d) => d.dataset.state), ['ready', 'working', 'needs-you', 'waiting', 'failed', 'todo'], 'Δ1: a mark carries its state');
  // Followed by an end word: hidden, done included (Δ4a); ask and failed stay named.
  assert.deepEqual(a.map((d) => d.getAttribute('aria-hidden')), ['true', 'true', null, 'true', null, 'true']);
  assert.equal(a[2].getAttribute('role'), 'img');
  assert.equal(a[2].getAttribute('aria-label'), 'Needs you');
  assert.equal(a[4].getAttribute('role'), 'img');
  assert.equal(a[4].getAttribute('aria-label'), 'Failed');

  const b = dots(noWord);
  assert.deepEqual(b.map((d) => d.getAttribute('aria-label')), ['Done', 'Working', 'Needs you', 'Waiting', 'Failed', 'Not started'],
    'a mark with end "" has a spoken name');
  assert.ok(b.every((d) => d.getAttribute('role') === 'img' && !d.hasAttribute('aria-hidden')));
  assert.deepEqual(b.map((d) => d.dataset.state), ['ready', 'working', 'needs-you', 'waiting', 'failed', 'todo']);

  const unknown = plans({ rows: [{ mark: 'odd', text: 'x', end: '', child: false, opens: null }] });
  assert.equal(rowsOf(paintWidget(doc, null, unknown, calls().handlers))[0].querySelector('.chat-widget-mark').children.length, 0,
    'an unknown mark draws no dot');
});

test('card: the end word sits in its own span beside the chevron', () => {
  const view = plans({ rows: [fileRow('Roles and permissions', 'work', 'Working · Plan')] });
  const el = paintWidget(doc, null, view, calls().handlers);
  const end = rowsOf(el)[0].querySelector('.chat-widget-end');
  assert.equal(end.textContent, 'Working · Plan');
  assert.equal(end.children.length, 2, 'the word span and the chevron');
  assert.equal(end.children[0].textContent, 'Working · Plan');
  assert.ok(end.children[1].querySelector('svg'), 'the chevron survives the word');
  paintWidget(doc, el, plans({ rows: [fileRow('Roles and permissions', 'work', 'Working · Build')] }), calls().handlers);
  assert.equal(end.textContent, 'Working · Build');
  assert.ok(end.children[1].querySelector('svg'), 'and survives a repaint of the word');
});

test('card: child rows and +N more', () => {
  const { log, handlers } = calls();
  const rows = [
    { mark: 'work', text: 'Sweep', end: '1 of 3', child: false, opens: null },
    { mark: 'done', text: 'Item one', end: '', child: true, opens: null },
    { mark: 'work', text: 'Item two', end: 'Working', child: true, opens: null },
  ];
  const el = paintWidget(doc, null, plans({ rows, more: 5, moreOpens: { run: 'p_9' } }), handlers);
  const lis = [...el.querySelectorAll('ul.chat-widget-rows > li')];
  assert.equal(lis.length, 4);
  const kids = el.querySelectorAll('.chat-widget-row.is-child');
  assert.equal(kids.length, 2);
  assert.equal(kids[0].tagName, 'DIV');
  const more = lis[3].firstElementChild;
  assert.equal(more.tagName, 'BUTTON');
  assert.equal(more.type, 'button');
  assert.equal(more.className, 'row-btn chat-widget-row chat-widget-more');
  assert.equal(more.textContent, '+5 more');
  more.click();
  assert.deepEqual(log, [['open', { run: 'p_9' }, 'plans']]);

  const none = paintWidget(doc, null, plans({ rows, more: 5, moreOpens: null }), handlers);
  const dead = none.querySelector('.chat-widget-more');
  assert.equal(dead.tagName, 'DIV');
  assert.equal(dead.textContent, '+5 more');
  assert.equal(dead.classList.contains('row-btn'), false);

  const noMore = paintWidget(doc, null, plans({ rows }), handlers);
  assert.equal(noMore.querySelector('.chat-widget-more'), null, 'no "+N more" row when more is 0');
});

test('card: folded', () => {
  const el = paintWidget(doc, null, plans({ folded: true }), calls().handlers);
  assert.equal(el.querySelector('ul.chat-widget-rows').hidden, true);
  const fold = el.querySelector('.chat-widget-fold');
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.equal(el.hasAttribute('data-folded'), true);
  assert.equal(fold.querySelector('.chat-widget-name').textContent, 'Plans', 'the title still drawn');
  assert.equal(fold.querySelector('.chat-widget-sub').textContent, '4 files', 'the sub-line still drawn');
  paintWidget(doc, el, plans(), calls().handlers);
  assert.equal(el.querySelector('ul.chat-widget-rows').hidden, false, 'unfolded again');
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.equal(el.hasAttribute('data-folded'), false);
});

test('card: repaint keeps the element', () => {
  const first = calls();
  const el = paintWidget(doc, null, plans(), first.handlers);
  const all = [...el.querySelectorAll('*')];
  const keptText = rowsOf(el)[0].querySelector('.chat-widget-text').firstChild;
  const ids = [el.querySelector('.chat-widget-fold').id, el.querySelector('.chat-widget-rows').id];
  const changed = plans();
  changed.rows = changed.rows.map((r, i) => (i === 2 ? fileRow('Search, again', 'done') : r));
  const second = calls();
  const back = paintWidget(doc, el, changed, second.handlers);
  assert.equal(back, el, 'the same element back');
  assert.equal(rowsOf(el)[2].querySelector('.chat-widget-text').textContent, 'Search, again');
  assert.equal(rowsOf(el)[2].getAttribute('aria-label'), 'Open Search, again');
  const now = [...el.querySelectorAll('*')];
  assert.equal(now.length, all.length);
  assert.ok(all.every((n, i) => now[i] === n), 'no other node replaced');
  assert.equal(rowsOf(el)[0].querySelector('.chat-widget-text').firstChild, keptText, 'an unchanged text is not rewritten');
  assert.deepEqual([el.querySelector('.chat-widget-fold').id, el.querySelector('.chat-widget-rows').id], ids, 'the ids kept');
  assert.equal(el.querySelector('.chat-widget-fold').getAttribute('aria-controls'), ids[1]);

  rowsOf(el)[2].click();
  el.querySelector('.chat-widget-fold').click();
  assert.deepEqual(first.log, [], 'the old handlers are not called');
  assert.deepEqual(second.log, [['open', { file: { run: 'p_1', path: 'Search, again.md' } }, 'plans'], ['fold', 'plans']],
    'the newest view and handlers answer');

  const fewer = plans({ rows: plans().rows.slice(0, 2), sub: '' });
  paintWidget(doc, el, fewer, second.handlers);
  assert.equal(rowsOf(el).length, 2, 'rows that went are removed');
  assert.equal(el.querySelector('.chat-widget-sub'), null, 'the sub-line goes with its text');
  paintWidget(doc, el, plans(), second.handlers);
  assert.equal(rowsOf(el).length, 4);
  assert.equal(el.querySelector('.chat-widget-sub').textContent, '4 files');

  const unloaded = plans();
  unloaded.rows = unloaded.rows.map((r, i) => (i === 0 ? { ...r, mark: null } : r));
  paintWidget(doc, el, unloaded, second.handlers);
  assert.equal(rowsOf(el)[0].querySelector('.chat-widget-mark').children.length, 0, 'a mark that went leaves the box empty');

  // A "+N more" slot that becomes a plain row of the same tag is rebuilt as a row.
  const plain = (t) => ({ mark: 'wait', text: t, end: '', child: false, opens: null });
  paintWidget(doc, el, plans({ rows: [plain('a')], more: 3, moreOpens: null }), second.handlers);
  assert.equal(el.querySelector('.chat-widget-more').tagName, 'DIV');
  paintWidget(doc, el, plans({ rows: [plain('a'), plain('b')] }), second.handlers);
  assert.equal(el.querySelector('.chat-widget-more'), null);
  assert.equal(rowsOf(el)[1].querySelector('.chat-widget-text').textContent, 'b');
  assert.ok(rowsOf(el)[1].querySelector('.chat-widget-mark > .status-dot.is-grey-ring'));
});

test('card: text is text', () => {
  const evil = '<img src=x onerror=1>';
  const view = plans({ title: evil, sub: evil, rows: [{ mark: 'wait', text: evil, end: evil, child: false, opens: { run: 'p_1' } }] });
  const el = paintWidget(doc, null, view, calls().handlers);
  assert.equal(el.querySelector('img'), null, 'no element is made from it');
  assert.equal(el.getAttribute('aria-label'), evil);
  assert.equal(el.querySelector('.chat-widget-name').textContent, evil);
  assert.equal(el.querySelector('.chat-widget-sub').textContent, evil);
  assert.equal(el.querySelector('.chat-widget-text').textContent, evil);
  assert.equal(el.querySelector('.chat-widget-end').textContent, evil);
  assert.equal(el.querySelector('.chat-widget-hide').getAttribute('aria-label'), `Hide ${evil}`);
});

// ---- buttons (02-4, C12; Δ2: a button that cannot be pressed stays focusable, aria-disabled, never `disabled`) ----

const btn = (id, label, state = 'ready', extra = {}) => ({ id, label, state, ...extra });
const buttonsOf = (el) => [...el.querySelectorAll(':scope > .chat-widget-btns > button')];

test('card: a folded card keeps its buttons, enabled (W39)', () => {
  const { log, handlers } = calls();
  const el = paintWidget(doc, null, plans({ folded: true, buttons: [btn('build-all', 'Build all in a row')] }), handlers);
  assert.equal(el.querySelector('ul.chat-widget-rows').hidden, true);
  const [b] = buttonsOf(el);
  assert.ok(b, 'the button is drawn below the folded rows');
  assert.equal(b.dataset.button, 'build-all');
  assert.equal(b.type, 'button');
  assert.equal(b.textContent, 'Build all in a row');
  assert.equal(b.disabled, false);
  assert.equal(b.hasAttribute('aria-disabled'), false);
  b.click();
  assert.deepEqual(log, [['press', 'plans', btn('build-all', 'Build all in a row')]]);
});

test('card: buttons in their states', () => {
  const { log, handlers } = calls();
  const view = (a, b) => plans({ buttons: [btn('build-all', 'Build all in a row', a), btn('one', 'Build one', b)] });
  const el = paintWidget(doc, null, view('ready', 'ready'), handlers);
  assert.equal(el.hasAttribute('data-btns'), true, 'a card with buttons');
  const box = el.querySelector(':scope > .chat-widget-btns');
  assert.equal(box.previousElementSibling, el.querySelector('ul.chat-widget-rows'), 'after the rows');
  let [first, second] = buttonsOf(el);
  assert.equal(first.className, 'btn btn-primary btn-block');
  assert.equal(second.className, 'btn btn-block');
  assert.deepEqual([first.textContent, second.textContent], ['Build all in a row', 'Build one']);
  for (const [state, label] of [['waiting', 'Waiting for your answer'], ['starting', 'Starting…'], ['scheduled', 'Scheduled']]) {
    const again = paintWidget(doc, el, view(state, 'ready'), handlers);
    assert.equal(again, el);
    [first, second] = buttonsOf(el);
    assert.equal(first.textContent, label, state);
    assert.equal(first.className, 'btn btn-primary btn-block', `${state}: the same class`);
    assert.equal(first.getAttribute('aria-disabled'), 'true', `${state}: not pressable`);
    assert.equal(first.disabled, false, `${state}: focusable, never disabled (Δ2)`);
    assert.equal(first.hasAttribute('aria-busy'), false);
    assert.equal(second.hasAttribute('aria-disabled'), false, 'the other button stays ready');
  }
  // A press in flight (the column's guard): aria-busy, aria-disabled, the label kept.
  paintWidget(doc, el, plans({ buttons: [btn('build-all', 'Build all in a row', 'ready', { busy: true })] }), handlers);
  [first] = buttonsOf(el);
  assert.equal(buttonsOf(el).length, 1, 'a button that went is removed');
  assert.equal(first.textContent, 'Build all in a row');
  assert.equal(first.getAttribute('aria-busy'), 'true');
  assert.equal(first.getAttribute('aria-disabled'), 'true');
  assert.equal(first.disabled, false);
  // Ready again: both attributes go.
  paintWidget(doc, el, view('ready', 'ready'), handlers);
  [first, second] = buttonsOf(el);
  assert.equal(first.hasAttribute('aria-busy'), false);
  assert.equal(first.hasAttribute('aria-disabled'), false);
  second.click();
  assert.deepEqual(log, [['press', 'plans', btn('one', 'Build one')]], 'the press names its own button');
  // No buttons: the box and data-btns go.
  paintWidget(doc, el, plans(), handlers);
  assert.equal(el.querySelector('.chat-widget-btns'), null);
  assert.equal(el.hasAttribute('data-btns'), false);
});

test('card: a held button still reports its click; the column decides (Δ2)', () => {
  const { log, handlers } = calls();
  const el = paintWidget(doc, null, plans({ buttons: [btn('build-all', 'Build all in a row', 'waiting')] }), handlers);
  buttonsOf(el)[0].click();
  assert.deepEqual(log, [['press', 'plans', btn('build-all', 'Build all in a row', 'waiting')]]);
});

// ---- a row's piece (chat flow C20): painted by chat/widget-pieces.mjs, the box the row's first part ----

const pieceRow = (piece, extra = {}) => ({ mark: null, text: 'Tasks', end: '', child: false, opens: null, piece, ...extra });

test('card: a row\'s piece (chat flow C20) is its first part; a repaint keeps it in place, swaps its kind, and drops it', () => {
  const ring = (done) => plans({ sub: '', rows: [pieceRow({ kind: 'ring', done, total: 8 }, { opens: { run: 'p_1' }, text: 'Built' })] });
  const opened = [];
  const el = paintWidget(doc, null, ring(5), { open: (target) => opened.push(target) });
  const [row] = rowsOf(el);
  assert.equal(row.tagName, 'BUTTON');
  assert.equal(row.dataset.piece, 'ring');
  assert.equal(row.getAttribute('aria-label'), 'Open Built');
  const svg = row.querySelector('.chat-widget-piece > svg');
  assert.equal(svg.getAttribute('aria-label'), '5 of 8');
  paintWidget(doc, el, ring(6), { open: (target) => opened.push(target) });
  assert.equal(rowsOf(el)[0], row, 'the same row');
  assert.equal(row.querySelector('svg'), svg, 'the same svg');
  assert.equal(svg.getAttribute('aria-label'), '6 of 8');
  svg.dispatchEvent(new doc.defaultView.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(opened, [{ run: 'p_1' }], 'a press on the picture opens what the row opens');
  paintWidget(doc, el, plans({ sub: '', rows: [pieceRow({ kind: 'clock', since: new Date().toISOString() }, { opens: { run: 'p_1' }, text: 'Built' })] }), {});
  assert.equal(row.dataset.piece, 'clock');
  assert.equal(row.querySelector('.chat-piece-ring'), null, 'the ring went');
  assert.ok(row.querySelector('.chat-widget-end .ic svg'), 'the chevron stays');
  assert.equal(row.querySelector('.chat-piece-clock').textContent, '0:00');
  paintWidget(doc, el, plans({ sub: '', rows: [pieceRow(null, { opens: { run: 'p_1' }, text: 'Built' })] }), {});
  assert.equal(rowsOf(el)[0], row);
  assert.equal(row.hasAttribute('data-piece'), false);
  assert.equal(row.querySelector('.chat-widget-piece'), null);
  assert.deepEqual([...row.children].map((n) => n.className), ['chat-widget-mark', 'chat-widget-text', 'chat-widget-end']);
});
