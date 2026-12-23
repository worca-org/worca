// The fields the export and import dialogs share, on their own (ui/public/requirements/tracker-form.mjs): selects and labels that
// keep what the person is doing across an answer, a ticket's text, and the state area.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { connFrom, connValue, createTrackerForm, focusLost, labelDraft, labelsField, mdBlocks, stateBox } from '../ui/public/requirements/tracker-form.mjs';

const page = usePage({ beforeEach, afterEach });
const form = () => createTrackerForm({ dialogGen: () => 1, shownDialog: () => null });
const button = (text) => { const b = page.document.createElement('button'); b.textContent = text; return b; };
const key = (node, name, more = {}) => {
  const e = new page.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more });
  node.dispatchEvent(e);
  return e.defaultPrevented;
};

test('a dialog is the one on screen only while its number is the current one', () => {
  let gen = 4;
  let dialog = {};
  const { live } = createTrackerForm({ dialogGen: () => gen, shownDialog: () => dialog });
  assert.equal(live(4), true);
  gen = 5;
  assert.equal(live(4), false, 'another dialog came: the number is read at the time of asking');
  assert.equal(live(5), true);
  dialog = null;
  assert.equal(live(5), false, 'no dialog is open');
});

test('a select keeps its options while they read the same, and its value when the asked one is not in the list', () => {
  const { exportSelect, syncSelect } = form();
  const changes = [];
  const wrap = exportSelect({ id: 'p', ui: 'setup-project', list: [{ value: 'A', label: 'Alpha' }, { value: 'B', label: 'Beta' }], value: 'B', onchange: () => changes.push(1) });
  page.document.body.append(wrap);
  const sel = wrap.querySelector('select');
  assert.deepEqual([sel.id, sel.dataset.ui, sel.value], ['p', 'setup-project', 'B']);
  const first = sel.options[0];
  syncSelect(sel, [{ value: 'A', label: 'Alpha' }, { value: 'B', label: 'Beta' }], 'A');
  assert.equal(sel.options[0], first, 'the same options are left alone, so an open list stays open');
  assert.equal(sel.value, 'A');
  syncSelect(sel, [{ value: 'A', label: 'Alpha' }, { value: 'B', label: 'Beta' }], 'gone');
  assert.equal(sel.value, 'A');
  syncSelect(sel, [{ value: 'A', label: 'Alpha two' }], 'A');
  assert.notEqual(sel.options[0], first);
  assert.deepEqual([...sel.options].map((o) => o.textContent), ['Alpha two']);
  assert.deepEqual(changes, []);
});

test('labels: Enter or a comma adds one, a chip takes one off, the fixed one stays last', () => {
  const said = [];
  const field = labelsField({ id: 'lab', ui: 'x', labels: ['one'], fixed: 'worca-FEAT-7', onChange: (next, ui) => said.push([next, ui]) });
  page.document.body.append(field);
  const input = field.querySelector('input');
  const chips = () => [...field.querySelectorAll('.req-export-lab')].map((c) => c.firstChild.textContent);
  assert.deepEqual(chips(), ['one', 'worca-FEAT-7']);
  input.value = ' two ';
  assert.equal(key(input, 'Enter'), true);
  assert.deepEqual(chips(), ['one', 'two', 'worca-FEAT-7']);
  assert.equal(input.value, '');
  input.value = 'three';
  assert.equal(key(input, 'Enter', { isComposing: true }), false, 'Enter that ends a composition adds nothing');
  assert.deepEqual(chips(), ['one', 'two', 'worca-FEAT-7']);
  key(input, ',');
  page.click(field.querySelector('[data-ui="x-x-0"]'));
  assert.deepEqual(chips(), ['two', 'three', 'worca-FEAT-7']);
  assert.equal(page.document.activeElement, input);
  assert.deepEqual(said, [[['one', 'two'], 'x-in'], [['one', 'two', 'three'], 'x-in'], [['two', 'three'], 'x-in']]);
  assert.equal(field.querySelectorAll('.req-export-fixed button').length, 0, 'the fixed label has no remove button');
});

test('a label being typed survives the field being built again, with its caret', () => {
  const draft = labelDraft();
  const make = () => { const f = labelsField({ id: 'lab', ui: 'x', labels: [], onChange: () => {}, draft }); page.document.body.replaceChildren(f); return f.querySelector('input'); };
  const before = make();
  before.value = 'urgent';
  before.setSelectionRange(2, 4);
  before.dispatchEvent(new page.window.Event('input'));
  const after = make();
  assert.notEqual(after, before);
  assert.equal(after.value, 'urgent');
  after.focus();
  assert.deepEqual([after.selectionStart, after.selectionEnd], [2, 4]);
});

test('a ticket text is drawn as headings, lists and paragraphs, never as HTML', () => {
  const box = page.document.createElement('div');
  box.append(...mdBlocks('## Goal\nShip <b>it</b>\n- one\n- two\n1. first\n\nFrom Worca FEAT-7'));
  assert.deepEqual([...box.children].map((el) => [el.tagName, el.textContent]),
    [['H4', 'Goal'], ['P', 'Ship <b>it</b>'], ['UL', 'onetwo'], ['OL', 'first'], ['P', 'From Worca FEAT-7']]);
  assert.equal(box.querySelector('b'), null);
  assert.equal(box.lastChild.className, 'req-export-sig');
});

test('the state area: one alert line, and the same buttons again keep their place and the focus', () => {
  const box = stateBox();
  page.document.body.append(...box.els);
  const retry = button('Try again');
  box.show('It failed.', { note: 'Nothing was recorded.', buttons: [retry], warn: true });
  const [alert, btns, hint] = box.els;
  assert.deepEqual([alert.textContent, btns.hidden, hint.textContent, hint.hidden, alert.classList.contains('is-warn')], ['It failed.', false, 'Nothing was recorded.', false, true]);
  retry.focus();
  box.show('It failed again.', { buttons: [retry] });
  assert.equal(page.document.activeElement, retry);
  assert.deepEqual([alert.textContent, hint.hidden, alert.classList.contains('is-warn')], ['It failed again.', true, false]);
  box.clear();
  assert.deepEqual([alert.textContent, btns.hidden, btns.children.length], ['', true, 0]);
});

test('the focus moves on only when it was lost', () => {
  const [a, b] = [button('a'), button('b')];
  page.document.body.append(a, b);
  a.focus();
  focusLost(b);
  assert.equal(page.document.activeElement, a, 'someone is there');
  a.hidden = true;
  focusLost(b);
  assert.equal(page.document.activeElement, b, 'the control went away under the focus');
  b.remove();
  a.hidden = false;
  focusLost(a);
  assert.equal(page.document.activeElement, a, 'the focus was nowhere');
});

test('a connection as a select value and back', () => {
  const c = { plugin: 'jira', sourceId: 'cloud', profile: null };
  assert.equal(connValue(c), 'jira|cloud|');
  assert.deepEqual(connFrom(connValue(c)), c);
  assert.deepEqual(connFrom(connValue({ ...c, profile: 'work' })), { ...c, profile: 'work' });
});
