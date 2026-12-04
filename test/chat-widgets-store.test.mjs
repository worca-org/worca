// test/chat-widgets-store.test.mjs — the chat's widget column and its store (plan 01 C5, README S4). A real thread
// on a temp home; `tierOf` injected, so no run is read. Neutral fixtures: no workflow or agent of the product.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { getDb, prepare, tx } from '../src/core/db.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { createThread, getThread, listThreads } from '../src/core/ask/store.mjs';
import { checkWidgetInput } from '../src/shared/chat-widgets/check.mjs';
import {
  ChatWidgetsError, EMPTY_WIDGET_DOC, readWidgetDoc, writeWidgetList, setWidgetFolded, setWidgetHidden, holdButton,
  setHoldState, swapButton, widgetHeaderFacts, columnHoldsCard,
} from '../src/core/chat-widgets/store.mjs';

useTempHome(after);

/** The checker's canonical records (D6): what the tool hands the store. */
const canon = (...widgets) => {
  const r = checkWidgetInput({ widgets });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  return r.widgets;
};
const BUTTON = { id: 'build-all', label: 'Build all in a row', propose: { tool: 'propose_run', input: { title: 'Build all' } } };
const P = { id: 'plans', title: 'Plans', rows: [{ label: 'Draft', state: 'done' }, { label: 'Review' }], buttons: [BUTTON] };
const A = { id: 'notes', title: 'Notes', rows: [{ label: 'One', state: 'done' }, { label: 'Two' }] };
const B = { id: 'live', title: 'Live', rows: [{ label: 'Go', state: 'wait' }, { label: 'Stop' }] };
const PLANNING = { id: 'planning', title: 'Planning', rows: [{ label: 'First' }, { label: 'Second' }] };
const tier3 = () => 3;
const rowOf = (id) => prepare('SELECT updated_at, widgets FROM ask_threads WHERE id = ?').get(id);

let thread;
beforeEach(() => { thread = createThread({ title: 'chat' }).id; });

test('an empty chat reads the empty document; nothing is in the thread row or the list', () => {
  assert.deepEqual(readWidgetDoc(thread), EMPTY_WIDGET_DOC);
  assert.deepEqual(EMPTY_WIDGET_DOC, { v: 1, rev: 0, widgets: [], folded: [], hidden: [], holds: {} });
  assert.ok(Object.isFrozen(EMPTY_WIDGET_DOC));
  const before = rowOf(thread).updated_at;
  writeWidgetList(thread, canon(A), { tierOf: tier3 });
  assert.equal(rowOf(thread).updated_at, before, 'a write never bumps Last activity');
  assert.ok(!('widgets' in getThread(thread)));
  assert.ok(listThreads().length > 0);
  for (const t of listThreads()) assert.ok(!('widgets' in t), 'the Chats list row has no widgets key');
  // readWidgetDoc hands out a copy: changing it changes nothing stored.
  const doc = readWidgetDoc(thread);
  doc.widgets.length = 0;
  assert.equal(readWidgetDoc(thread).widgets.length, 1);
});

test('the same list twice changes nothing (W12)', () => {
  const first = writeWidgetList(thread, canon(P), { tierOf: tier3 });
  assert.equal(first.changed, true);
  assert.equal(first.doc.rev, 1);
  assert.deepEqual(first.hidden, []);
  assert.deepEqual(readWidgetDoc(thread), first.doc);
  const again = writeWidgetList(thread, canon(P), { tierOf: tier3 });
  assert.equal(again.changed, false);
  assert.equal(again.doc.rev, 1);
  const reordered = { buttons: [{ propose: { input: { title: 'Build all' }, tool: 'propose_run' }, label: 'Build all in a row', id: 'build-all' }],
    rows: [{ state: 'done', label: 'Draft' }, { label: 'Review' }], title: 'Plans', id: 'plans' };
  const third = writeWidgetList(thread, canon(reordered), { tierOf: tier3 });
  assert.equal(third.changed, false);
  assert.equal(readWidgetDoc(thread).rev, 1);
});

test('the order: a button first, then work, ask or failed, then the rest (W38)', () => {
  let tiers = { notes: 3, live: 2 };
  const tierOf = (w) => tiers[w.id] ?? 3;
  const r = writeWidgetList(thread, canon(A, B, P), { tierOf });
  assert.deepEqual(r.doc.widgets.map((w) => w.id), ['plans', 'live', 'notes']);
  assert.deepEqual(readWidgetDoc(thread).widgets.map((w) => w.id), ['plans', 'live', 'notes']);
  // Stable inside a group: the chat's order.
  const t2 = createThread({ title: 'two' }).id;
  const C = { ...A, id: 'more', title: 'More' };
  assert.deepEqual(writeWidgetList(t2, canon(C, A), { tierOf: tier3 }).doc.widgets.map((w) => w.id), ['more', 'notes']);
  // D7: the tiers change later and the same list (in another order) is sent again: nothing changed, no new order.
  tiers = { notes: 2, live: 3 };
  const again = writeWidgetList(thread, canon(P, A, B), { tierOf });
  assert.equal(again.changed, false);
  assert.deepEqual(readWidgetDoc(thread).widgets.map((w) => w.id), ['plans', 'live', 'notes']);
  // A change orders again with the tiers of now.
  const changed = writeWidgetList(thread, canon(A, B, { ...P, title: 'Plans 2' }), { tierOf });
  assert.equal(changed.changed, true);
  assert.deepEqual(changed.doc.widgets.map((w) => w.id), ['plans', 'notes', 'live']);
});

test('hidden by id and by title (W41)', () => {
  writeWidgetList(thread, canon(PLANNING, A), { tierOf: tier3 });
  const hid = setWidgetHidden(thread, 'planning', true, { tierOf: tier3 });
  assert.equal(hid.changed, true);
  assert.deepEqual(hid.doc.hidden, [{ id: 'planning', title: 'Planning', was: canon(PLANNING)[0] }]);
  assert.deepEqual(hid.doc.widgets.map((w) => w.id), ['notes']);
  const byId = writeWidgetList(thread, canon(A, { ...PLANNING, rows: [{ label: 'Other' }, { label: 'Rows' }] }), { tierOf: tier3 });
  assert.deepEqual(byId.hidden, ['planning']);
  assert.deepEqual(readWidgetDoc(thread).widgets.map((w) => w.id), ['notes']);
  const byTitle = writeWidgetList(thread, canon(A, { ...PLANNING, id: 'planning-2' }), { tierOf: tier3 });
  assert.deepEqual(byTitle.hidden, ['planning-2']);
  assert.deepEqual(readWidgetDoc(thread).widgets.map((w) => w.id), ['notes']);
  const shown = writeWidgetList(thread, canon(A, PLANNING), { show: ['planning'], tierOf: tier3 });
  assert.equal(shown.changed, true);
  assert.deepEqual(shown.hidden, []);
  assert.deepEqual(shown.doc.widgets.map((w) => w.id), ['notes', 'planning']);
  assert.deepEqual(shown.doc.hidden, []);
});

test('the title match is for a new widget only: a shown widget that shares a hidden one\'s title stays (W41)', () => {
  const X = { ...PLANNING, id: 'plans-x', title: 'Plans' };
  const Z = { ...PLANNING, id: 'plans-z', title: 'Plans', rows: [{ label: 'Other' }, { label: 'Rows' }] };
  writeWidgetList(thread, canon(X, Z), { tierOf: tier3 });
  setWidgetHidden(thread, 'plans-z', true, { tierOf: tier3 });
  const rev = readWidgetDoc(thread).rev;
  const r = writeWidgetList(thread, canon(X), { tierOf: tier3 });
  assert.equal(r.changed, false);
  assert.deepEqual(r.hidden, []);
  const doc = readWidgetDoc(thread);
  assert.equal(doc.rev, rev);
  assert.deepEqual(doc.widgets.map((w) => w.id), ['plans-x']);
  assert.deepEqual(doc.hidden.map((h) => h.id), ['plans-z']);
  assert.ok(doc.hidden[0].was, 'Z can still come back');
  // A hidden id sent again is still left out by its id.
  assert.deepEqual(writeWidgetList(thread, canon(X, Z), { tierOf: tier3 }).hidden, ['plans-z']);
});

test('the title match is for a new widget only: showing one hidden id keeps a same-titled hidden sibling hidden (W41)', () => {
  const X = { ...PLANNING, id: 'plans-x', title: 'Plans' };
  const Z = { ...PLANNING, id: 'plans-z', title: 'Plans', rows: [{ label: 'Other' }, { label: 'Rows' }] };
  writeWidgetList(thread, canon(X, Z), { tierOf: tier3 });
  setWidgetHidden(thread, 'plans-x', true, { tierOf: tier3 });
  setWidgetHidden(thread, 'plans-z', true, { tierOf: tier3 });
  const r = writeWidgetList(thread, canon(X), { show: ['plans-x'], tierOf: tier3 });
  assert.equal(r.changed, true);
  assert.deepEqual(r.hidden, []);
  const doc = readWidgetDoc(thread);
  assert.deepEqual(doc.widgets.map((w) => w.id), ['plans-x']);
  assert.deepEqual(doc.hidden.map((h) => h.id), ['plans-z'], 'the person\'s hide of Z stays');
  // A later send of Z is still left out.
  assert.deepEqual(writeWidgetList(thread, canon(X, Z), { tierOf: tier3 }).hidden, ['plans-z']);
});

test('every write runs inside one transaction', () => {
  writeWidgetList(thread, canon(A), { tierOf: tier3 });
  const calls = [
    () => writeWidgetList(thread, canon(A, B), { tierOf: tier3 }),
    () => setWidgetFolded(thread, 'notes', true),
    () => setWidgetHidden(thread, 'notes', true, { tierOf: tier3 }),
  ];
  // tx() is not reentrant: a write that opens its own transaction throws inside an outer one.
  for (const call of calls) assert.throws(() => tx(call), /nested tx/);
  assert.deepEqual(readWidgetDoc(thread).widgets.map((w) => w.id), ['notes'], 'nothing written');
});

test('show brings back a widget hidden under another id when the title matches', () => {
  writeWidgetList(thread, canon(PLANNING), { tierOf: tier3 });
  setWidgetHidden(thread, 'planning', true, { tierOf: tier3 });
  const r = writeWidgetList(thread, canon({ ...PLANNING, id: 'planning-2' }), { show: ['planning-2'], tierOf: tier3 });
  assert.deepEqual(r.hidden, []);
  assert.deepEqual(r.doc.widgets.map((w) => w.id), ['planning-2']);
  assert.deepEqual(r.doc.hidden, []);
});

test('Undo lives until the chat\'s next accepted change', () => {
  writeWidgetList(thread, canon(PLANNING, A), { tierOf: tier3 });
  setWidgetFolded(thread, 'planning', true);
  const hid = setWidgetHidden(thread, 'planning', true, { tierOf: tier3 });
  assert.deepEqual(hid.doc.hidden[0].was, canon(PLANNING)[0]);
  assert.deepEqual(hid.doc.folded, ['planning'], 'its fold stays');
  assert.deepEqual(setWidgetHidden(thread, 'planning', true, { tierOf: tier3 }).changed, false, 'already hidden');
  const back = setWidgetHidden(thread, 'planning', false, { tierOf: tier3 });
  assert.equal(back.changed, true);
  assert.deepEqual(back.doc.widgets.map((w) => w.id), ['notes', 'planning'], 'back at the end of its group');
  assert.deepEqual(back.doc.hidden, []);
  assert.deepEqual(back.doc.folded, ['planning']);
  assert.equal(setWidgetHidden(thread, 'planning', false, { tierOf: tier3 }).changed, false, 'nothing hidden');
  assert.equal(setWidgetHidden(thread, 'nope', true, { tierOf: tier3 }).changed, false, 'not shown');
  setWidgetHidden(thread, 'planning', true, { tierOf: tier3 });
  // The same list the chat already has (the hidden one left out) is not a change: Undo stays.
  assert.equal(writeWidgetList(thread, canon(A), { tierOf: tier3 }).changed, false);
  assert.ok(readWidgetDoc(thread).hidden[0].was);
  const accepted = writeWidgetList(thread, canon({ ...A, title: 'Notes 2' }), { tierOf: tier3 });
  assert.equal(accepted.changed, true);
  assert.equal(accepted.doc.hidden[0].was, null);
  const rev = readWidgetDoc(thread).rev;
  assert.deepEqual(setWidgetHidden(thread, 'planning', false, { tierOf: tier3 }), { error: 'gone' });
  assert.equal(readWidgetDoc(thread).rev, rev);
});

test('fold: only a shown widget, no new order, nothing twice', () => {
  writeWidgetList(thread, canon(A, B), { tierOf: tier3 });
  const r = setWidgetFolded(thread, 'live', true);
  assert.equal(r.changed, true);
  assert.equal(r.doc.rev, 2);
  assert.deepEqual(r.doc.folded, ['live']);
  assert.deepEqual(r.doc.widgets.map((w) => w.id), ['notes', 'live']);
  assert.equal(setWidgetFolded(thread, 'live', true).changed, false);
  assert.equal(setWidgetFolded(thread, 'nope', true).changed, false);
  const open = setWidgetFolded(thread, 'live', false);
  assert.equal(open.changed, true);
  assert.deepEqual(open.doc.folded, []);
  assert.equal(open.doc.rev, 3);
  setWidgetFolded(thread, 'live', true);
  // A widget the chat removes loses its fold.
  assert.deepEqual(writeWidgetList(thread, canon(A), { tierOf: tier3 }).doc.folded, []);
});

test('holds follow the button (W36)', () => {
  writeWidgetList(thread, canon(P, A), { tierOf: tier3 });
  const doc = holdButton(thread, 'plans', 'build-all', 'card_1a2b3c4d');
  assert.deepEqual(doc.holds, { 'plans/build-all': { card: 'card_1a2b3c4d', state: 'waiting' } });
  assert.equal(doc.rev, 2);
  assert.equal(holdButton(thread, 'plans', 'nope', 'card_1a2b3c4d'), null);
  assert.equal(holdButton(thread, 'nope', 'build-all', 'card_1a2b3c4d'), null);
  // The same widget written again (its rows changed): the hold stays.
  const same = writeWidgetList(thread, canon({ ...P, rows: [{ label: 'Draft', state: 'done' }, { label: 'Review', state: 'done' }] }, A), { tierOf: tier3 });
  assert.equal(same.changed, true);
  assert.deepEqual(same.doc.holds, { 'plans/build-all': { card: 'card_1a2b3c4d', state: 'waiting' } });
  // Its propose changed: the hold goes.
  const moved = { ...P, buttons: [{ ...BUTTON, propose: { tool: 'propose_run', input: { title: 'Another' } } }] };
  assert.deepEqual(writeWidgetList(thread, canon(moved, A), { tierOf: tier3 }).doc.holds, {});
  // The widget removed: its hold and its fold go.
  holdButton(thread, 'plans', 'build-all', 'card_1a2b3c4d');
  setWidgetFolded(thread, 'plans', true);
  const gone = writeWidgetList(thread, canon(A), { tierOf: tier3 });
  assert.deepEqual(gone.doc.holds, {});
  assert.deepEqual(gone.doc.folded, []);
});

test('holds are kept across hide and Undo', () => {
  writeWidgetList(thread, canon(P, A), { tierOf: tier3 });
  holdButton(thread, 'plans', 'build-all', 'card_1a2b3c4d');
  const hid = setWidgetHidden(thread, 'plans', true, { tierOf: tier3 });
  assert.deepEqual(hid.doc.holds, { 'plans/build-all': { card: 'card_1a2b3c4d', state: 'waiting' } });
  const back = setWidgetHidden(thread, 'plans', false, { tierOf: tier3 });
  assert.deepEqual(back.doc.holds, { 'plans/build-all': { card: 'card_1a2b3c4d', state: 'waiting' } });
  assert.deepEqual(back.doc.widgets.map((w) => w.id), ['plans', 'notes'], 'a widget with a button orders first');
});

test('swap: the button becomes a live row of the run', () => {
  writeWidgetList(thread, canon(P, A), { tierOf: tier3 });
  holdButton(thread, 'plans', 'build-all', 'card_1a2b3c4d');
  const rev = readWidgetDoc(thread).rev;
  const r = swapButton(thread, 'card_1a2b3c4d', { run: '3f9a1c2e' }, { tierOf: tier3 });
  assert.equal(r.changed, true);
  assert.equal(r.doc.rev, rev + 1);
  const plans = r.doc.widgets.find((w) => w.id === 'plans');
  assert.deepEqual(plans.buttons, []);
  assert.deepEqual(plans.rows.at(-1), { bind: { run: '3f9a1c2e' }, label: 'Build all in a row' });
  assert.deepEqual(r.doc.holds, {});
  assert.deepEqual(r.doc.widgets.map((w) => w.id), ['plans', 'notes'], 'ordered again: no button now, the chat\'s order');
  assert.deepEqual(readWidgetDoc(thread), r.doc);
  // An unknown card: unchanged.
  assert.equal(swapButton(thread, 'card_ffffffff', { run: '3f9a1c2e' }, { tierOf: tier3 }).changed, false);
  assert.equal(readWidgetDoc(thread).rev, rev + 1);
});

test('swap: a widget with 12 rows gets a 13th; order again with the tiers of now', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ label: `Row ${i + 1}` }));
  writeWidgetList(thread, canon(A, { ...P, rows }), { tierOf: tier3 });
  holdButton(thread, 'plans', 'build-all', 'card_1a2b3c4d');
  const r = swapButton(thread, 'card_1a2b3c4d', { group: 'seq_0123456789ab' }, { tierOf: (w) => (w.id === 'plans' ? 2 : 3) });
  const plans = r.doc.widgets.find((w) => w.id === 'plans');
  assert.equal(plans.rows.length, 13);
  assert.deepEqual(plans.rows[12], { bind: { group: 'seq_0123456789ab' }, label: 'Build all in a row' });
  assert.deepEqual(r.doc.widgets.map((w) => w.id), ['plans', 'notes']);
});

test('swap on a hidden widget ends the hold and swaps the button in the copy kept for Undo (M12)', () => {
  writeWidgetList(thread, canon(P, A), { tierOf: tier3 });
  holdButton(thread, 'plans', 'build-all', 'card_1a2b3c4d');
  setWidgetHidden(thread, 'plans', true, { tierOf: tier3 });
  const r = swapButton(thread, 'card_1a2b3c4d', { run: '3f9a1c2e' }, { tierOf: tier3 });
  assert.equal(r.changed, true);
  assert.deepEqual(r.doc.holds, {});
  assert.deepEqual(r.doc.hidden[0].was.buttons, []);
  assert.deepEqual(r.doc.hidden[0].was.rows.at(-1), { bind: { run: '3f9a1c2e' }, label: 'Build all in a row' });
  assert.deepEqual(r.doc.widgets.map((w) => w.id), ['notes'], 'it stays hidden');
});

test('setHoldState: starting, scheduled, null; an unknown card changes nothing', () => {
  writeWidgetList(thread, canon(P), { tierOf: tier3 });
  holdButton(thread, 'plans', 'build-all', 'card_1a2b3c4d');
  const starting = setHoldState(thread, 'card_1a2b3c4d', 'starting');
  assert.equal(starting.changed, true);
  assert.deepEqual(starting.doc.holds['plans/build-all'], { card: 'card_1a2b3c4d', state: 'starting' });
  assert.equal(setHoldState(thread, 'card_1a2b3c4d', 'starting').changed, false);
  assert.equal(setHoldState(thread, 'card_1a2b3c4d', 'scheduled').doc.holds['plans/build-all'].state, 'scheduled');
  const released = setHoldState(thread, 'card_1a2b3c4d', null);
  assert.equal(released.changed, true);
  assert.deepEqual(released.doc.holds, {});
  const rev = readWidgetDoc(thread).rev;
  assert.deepEqual(setHoldState(thread, 'card_ffffffff', 'starting'), { changed: false, doc: readWidgetDoc(thread) });
  assert.equal(readWidgetDoc(thread).rev, rev);
});

test('a missing thread throws NO_THREAD', () => {
  const calls = [
    () => writeWidgetList('ask_ffffffff', canon(A), { tierOf: tier3 }),
    () => setWidgetFolded('ask_ffffffff', 'notes', true),
    () => setWidgetHidden('ask_ffffffff', 'notes', true, { tierOf: tier3 }),
    () => holdButton('ask_ffffffff', 'plans', 'build-all', 'card_1a2b3c4d'),
    () => setHoldState('ask_ffffffff', 'card_1a2b3c4d', null),
    () => swapButton('ask_ffffffff', 'card_1a2b3c4d', { run: '3f9a1c2e' }, { tierOf: tier3 }),
  ];
  for (const call of calls) {
    assert.throws(call, (e) => e instanceof ChatWidgetsError && e.code === 'NO_THREAD');
  }
});

test('a corrupt column reads as the empty document', () => {
  for (const bad of ['{not json', '[]', '"x"', '{"v":2,"rev":3,"widgets":[]}', 'null']) {
    getDb().prepare('UPDATE ask_threads SET widgets = ? WHERE id = ?').run(bad, thread);
    assert.deepEqual(readWidgetDoc(thread), EMPTY_WIDGET_DOC, bad);
  }
  // A write over a corrupt column starts from the empty document.
  assert.equal(writeWidgetList(thread, canon(A), { tierOf: tier3 }).doc.rev, 1);
});

test('the header facts', () => {
  assert.equal(widgetHeaderFacts(thread), null);
  writeWidgetList(thread, canon(P, PLANNING), { tierOf: tier3 });
  setWidgetHidden(thread, 'planning', true, { tierOf: tier3 });
  assert.deepEqual(widgetHeaderFacts(thread), { shown: [{ id: 'plans', title: 'Plans' }], hidden: ['planning'] });
  writeWidgetList(thread, canon(), { tierOf: tier3 });
  assert.deepEqual(widgetHeaderFacts(thread), { shown: [], hidden: ['planning'] });
});

test('columnHoldsCard', () => {
  assert.equal(columnHoldsCard(thread, 'card_1a2b3c4d'), false);
  writeWidgetList(thread, canon(P), { tierOf: tier3 });
  assert.equal(columnHoldsCard(thread, 'card_1a2b3c4d'), false);
  holdButton(thread, 'plans', 'build-all', 'card_1a2b3c4d');
  assert.equal(columnHoldsCard(thread, 'card_1a2b3c4d'), true);
  assert.equal(columnHoldsCard(thread, 'card_00000001'), false);
  assert.equal(columnHoldsCard('ask_ffffffff', 'card_1a2b3c4d'), false);
});

test('rev goes up by one per change and the stored JSON is the document', () => {
  writeWidgetList(thread, canon(A), { tierOf: tier3 });
  setWidgetFolded(thread, 'notes', true);
  const stored = JSON.parse(rowOf(thread).widgets);
  assert.deepEqual(stored, { v: 1, rev: 2, widgets: canon(A), folded: ['notes'], hidden: [], holds: {} });
});

test('with no tierOf the server\'s own tier orders the column', () => {
  const failed = { id: 'checks', title: 'Checks', rows: [{ label: 'Lint', state: 'failed' }, { label: 'Tests', state: 'done' }] };
  const r = writeWidgetList(thread, canon(A, failed, P));
  assert.deepEqual(r.doc.widgets.map((w) => w.id), ['plans', 'checks', 'notes']);
  setWidgetHidden(thread, 'plans', true);
  assert.deepEqual(setWidgetHidden(thread, 'plans', false).doc.widgets.map((w) => w.id), ['plans', 'checks', 'notes']);
});

test('a hidden widget keeps its holds while Undo lives, and loses them with it', () => {
  writeWidgetList(thread, canon(P, A), { tierOf: tier3 });
  holdButton(thread, 'plans', 'build-all', 'card_1a2b3c4d');
  setWidgetHidden(thread, 'plans', true, { tierOf: tier3 });
  // The chat sends what it has (the hidden widget left out, or sent again and left out): nothing changed.
  assert.equal(writeWidgetList(thread, canon(A), { tierOf: tier3 }).changed, false);
  assert.equal(writeWidgetList(thread, canon(P, A), { tierOf: tier3 }).changed, false);
  assert.deepEqual(readWidgetDoc(thread).holds, { 'plans/build-all': { card: 'card_1a2b3c4d', state: 'waiting' } });
  assert.equal(columnHoldsCard(thread, 'card_1a2b3c4d'), true);
  // An accepted change ends Undo, and the hidden widget's holds with it.
  const r = writeWidgetList(thread, canon({ ...A, title: 'Notes 2' }), { tierOf: tier3 });
  assert.equal(r.changed, true);
  assert.deepEqual(r.doc.holds, {});
  assert.equal(r.doc.hidden[0].was, null);
});

test('swap: a held button that is no longer on its widget only ends the hold', () => {
  writeWidgetList(thread, canon(P), { tierOf: tier3 });
  const doc = readWidgetDoc(thread);
  doc.holds = { 'plans/old': { card: 'card_1a2b3c4d', state: 'starting' } };
  getDb().prepare('UPDATE ask_threads SET widgets = ? WHERE id = ?').run(JSON.stringify(doc), thread);
  const r = swapButton(thread, 'card_1a2b3c4d', { run: '3f9a1c2e' }, { tierOf: tier3 });
  assert.equal(r.changed, true);
  assert.deepEqual(r.doc.holds, {});
  assert.deepEqual(r.doc.widgets, canon(P), 'no row added, the button kept');
});
