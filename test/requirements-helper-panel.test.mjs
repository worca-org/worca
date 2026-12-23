// Feature chat on its own (ui/public/requirements/helper-panel.mjs), over a stand-in page: what a send, a proposal and a draft do, what is
// kept across paints, and that a reply for a feature that is no longer shown changes nothing.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createMenus } from '../ui/public/requirements/parts.mjs';
import { createHelperPanel } from '../ui/public/requirements/helper-panel.mjs';

const page = usePage({ beforeEach, afterEach });
const HELPER = '/api/requirements/7/helper';
const feature = (over = {}) => ({ seq: 7, id: 'FEAT-7', status: 'your_turn', state: 'your_turn', busy: false, resetPeriod: 'monthly', interview: { label: 'Claude Code' },
  helper: { answering: false, messages: 0 }, ...over });
const chat = (messages = [], over = {}) => ({ messages, answering: false, estimate: null, ...over });
const po = (id, text, focus = null) => ({ id, role: 'po', text, focus, drafts: [], proposals: [], error: null });
const worca = (id, text, over = {}) => ({ id, role: 'worca', text, focus: null, roundTurnId: 11, drafts: [], proposals: [], error: null, costUsd: 0.02, model: 'claude-opus-5-5', modelLabel: 'Opus 5.5', ...over });
const prop = (n, over = {}) => ({ n, id: null, target: 'criterion', change: 'add', value: 'A new one.', before: null, reason: 'It is missing.', state: 'proposed', stale: false, askedAgain: false, ...over });
const ROUND = { turnId: 11, questions: [{ id: 'when', question: 'Until when?', options: ['Label', 'Pickup'] }, { id: 'who', question: 'Who pays?', options: [] }] };

const held = () => { let give; const p = new Promise((r) => { give = r; }); return { route: () => p, give }; };

/** Feature chat over a stand-in page that paints the panel alone. `state.server` is the chat a repaint reads. */
function rig(f = feature()) {
  page.body('<div id="host"></div>');
  const host = page.$('#host');
  const state = { f, seq: 7, focus: null, menu: null, server: null, reads: 0 };
  const { menu } = createMenus({ host, openKey: () => state.menu, setOpenKey: (k) => { state.menu = k; } });
  const draw = () => { host.replaceChildren(part.isOpen(state.f.seq) ? part.helperPanel(state.f) : ''); part.showNewest(state.f); };
  const part = createHelperPanel({
    host, menu, redraw: draw, seqShown: () => state.seq, setFocusNext: (k) => { state.focus = k; }, errText: (err) => `Said: ${err.message}`,
    repaint: async () => { state.reads += 1; if (state.server) part.takeChat(state.server); draw(); },
    notReadyBlock: (_f, o) => { const p = page.document.createElement('p'); p.className = 'not-ready'; p.textContent = `${o.title}: ${o.message}`; return p; },
  });
  const ui = (key) => host.querySelector(`[data-ui="${key}"]`);
  const type = (text) => { ui('helper-in').value = text; ui('helper-in').dispatchEvent(new page.window.Event('input')); };
  const open = (data = null) => { if (data) part.takeChat(data); part.toggleHelper(state.f); };
  return { part, state, host, ui, type, open, draw, $: (sel) => host.querySelector(sel), refusal: () => host.querySelector('.req-help-refusal')?.textContent ?? null,
    lines: () => [...host.querySelector('.req-help-log').children].map((el) => el.dataset.msg ?? el.className) };
}

test('the panel opens per feature, reads its chat, and gives the focus back to what opened it', () => {
  const { part, state, ui, open } = rig();
  open();
  assert.deepEqual([part.isOpen(7), part.isOpen(8), state.focus, state.reads], [true, false, 'helper-in', 1]);
  page.click(ui('helper-close'));
  assert.deepEqual([part.isOpen(7), state.focus], [false, 'helper-toggle']);
  part.helpMeAnswer(state.f, ROUND, ROUND.questions[1], 1);
  assert.deepEqual([ui('helper-in').value, page.$('.req-help-composer .req-help-cap').textContent], ['Who pays?', 'Help me answer · question 2']);
  const esc = new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  ui('helper-in').dispatchEvent(esc);
  assert.deepEqual([part.isOpen(7), state.focus, esc.defaultPrevented], [false, 'help-11-1', true]);
});

test('a send posts the text with its question once, and empties the composer', async () => {
  const { part, state, ui, type, refusal, lines } = rig();
  part.helpMeAnswer(state.f, ROUND, ROUND.questions[1], 1);
  type('Who pays, and why?');
  const hold = held();
  page.answers[`POST ${HELPER}/messages`] = hold.route;
  page.click(ui('helper-send'));
  page.click(ui('helper-send'));
  hold.give(chat([po(1, 'Who pays, and why?', { questionId: 'who', n: 2 })], { answering: true }));
  await page.settle();
  assert.deepEqual(page.sent('POST'), [[`${HELPER}/messages`, { text: 'Who pays, and why?', focus: { roundTurnId: 11, questionId: 'who', n: 2 } }]], 'a second press sends nothing');
  assert.deepEqual([ui('helper-in').value, ui('helper-send').disabled, refusal(), lines()], ['', true, null, ['1', 'req-help-waiting']]);
});

test('a refused send keeps the text and says why; a spent budget is said in the chat, until the chat moves on', async () => {
  const { part, ui, type, open, draw, refusal, $ } = rig();
  open(chat());
  type('And refunds?');
  page.answers[`POST ${HELPER}/messages`] = { status: 502, body: { error: 'no answer' } };
  page.click(ui('helper-send'));
  await page.settle();
  assert.match(refusal(), /^Said: /);
  assert.equal(ui('helper-in').value, 'And refunds?');
  page.answers[`POST ${HELPER}/messages`] = { status: 409, body: { error: 'spent', code: 'BUDGET' } };
  page.click(ui('helper-send'));
  await page.settle();
  assert.equal(refusal(), null);
  assert.match($('.req-help-budget').textContent, /for this month\./);
  part.takeChat(chat([po(1, 'And refunds?')]));
  draw();
  assert.equal($('.req-help-budget'), null);
});

test('a reply for a feature that is no longer shown is dropped, and holds up nothing on the one that is', async () => {
  const { part, state, ui, type, open, lines } = rig();
  open(chat());
  type('For the first one');
  const first = held(); const second = held();
  page.answers[`POST ${HELPER}/messages`] = (c) => (c.body.text === 'For the first one' ? first.route() : second.route());
  page.click(ui('helper-send'));
  part.reset();   // another feature, and back to this one
  part.takeChat(chat());
  part.keepText('');
  state.f = feature();
  await page.settle();
  open(); open();
  type('For this one');
  page.click(ui('helper-send'));
  assert.equal(page.sent('POST').length, 2, 'the earlier send does not hold this one');
  first.give(chat([po(1, 'For the first one')]));
  await page.settle();
  assert.deepEqual(lines(), ['req-help-empty'], 'the late reply is not shown');
  page.click(ui('helper-send'));
  assert.equal(page.sent('POST').length, 2, 'and it does not release the send that is still out');
  second.give(chat([po(2, 'For this one')]));
  await page.settle();
  assert.equal(lines()[0], '2');
});

test('a late answer or refusal is dropped, for a send and for a proposal', async () => {
  const controls = [['/messages', 'helper-send'], ['/messages/2/proposals/1/accept', 'prop-accept-2-1']];
  const answers = [{ status: 502, body: { error: 'no answer' } }, chat([po(9, 'Another chat')])];
  for (const [path, press] of controls) for (const late of answers) {
    page.calls.length = 0;
    const { part, state, ui, type, open, draw, refusal, lines } = rig();
    const visit = (route) => {
      part.takeChat(chat([worca(2, 'I suggest this.', { proposals: [prop(1)] })]));
      if (part.isOpen(7)) draw(); else open();
      type('Hello');
      page.answers[`POST ${HELPER}${path}`] = route;
      page.click(ui(press));
    };
    const hold = held();
    visit(hold.route);
    state.seq = 8;
    state.focus = null;
    hold.give(late);
    await page.settle();
    assert.deepEqual([refusal(), ui('helper-in').value, lines(), state.focus, state.reads], [null, 'Hello', ['2'], null, 1], path);
    state.seq = 7;
    const second = held();
    page.answers[`POST ${HELPER}${path}`] = second.route;
    page.click(ui(press));
    part.reset();   // away and back: the same feature, another visit
    visit(held().route);
    second.give(late);
    await page.settle();
    page.click(ui(press));
    assert.equal(page.sent('POST').length, 3, 'the control works again, and only its own answer frees it');
  }
});

test('Accept waits for the spec and the chat, Reject and Ask again too; a decided change has no buttons', async () => {
  const { state, ui, open, $ } = rig();
  const said = (over) => chat([worca(2, 'I suggest this.', { proposals: [prop(1, over), prop(2, { stale: true, before: 'x', change: 'reword', id: 'R-po-3' })] })]);
  open(said());
  state.server = said({ state: 'accepted', appliedId: 'R-po-6' });
  page.answers[`POST ${HELPER}/messages/2/proposals/1/accept`] = state.server;
  assert.equal($('[data-proposal="2-2"]').getAttribute('aria-label'), 'Out-of-date change: R-po-3');
  page.click(ui('prop-accept-2-1'));
  await page.settle();
  assert.deepEqual([state.focus, state.reads, ui('prop-accept-2-1')], ['prop-state-2-1', 2, null]);
  assert.equal(ui('prop-state-2-1').textContent, 'Accepted · now in the spec as your edit');
  page.answers[`POST ${HELPER}/messages/2/proposals/2/ask-again`] = { status: 404, body: { error: 'This change is no longer in the chat.' } };
  state.focus = null;
  page.click(ui('prop-ask-again-2-2'));
  await page.settle();
  assert.deepEqual([$('.req-help-refusal').textContent, state.focus], ['This change is no longer in the chat.', null], 'the server\'s own words, and the focus stays');
});

test('a paint keeps the nodes of what did not change, and turns the buttons off in place', () => {
  const { part, ui, open, draw, $ } = rig();
  const msgs = [po(1, 'What is missing?'), worca(2, 'This.', { proposals: [prop(1), prop(2)] })];
  open(chat(msgs));
  const [log, row, first, second] = [$('.req-help-log'), $('[data-msg="2"]'), $('[data-proposal="2-1"]'), $('[data-proposal="2-2"]')];
  part.takeChat(chat([msgs[0], { ...msgs[1], proposals: [prop(1, { state: 'rejected' }), prop(2)] }, po(3, 'More?')], { answering: true }));
  draw();
  assert.equal($('.req-help-log'), log);
  assert.equal($('[data-msg="2"]'), row);
  assert.notEqual($('[data-proposal="2-1"]'), first, 'the decided card is a new one');
  assert.equal($('[data-proposal="2-2"]'), second);
  assert.deepEqual([ui('prop-accept-2-2').disabled, ui('prop-reject-2-2').disabled], [true, false]);
});

test('the log goes to its newest message when one came, and stays put on any other paint', () => {
  const { part, open, draw, $ } = rig();
  open(chat([po(1, 'One')]));
  const log = $('.req-help-log');
  Object.defineProperty(log, 'scrollHeight', { value: 400 });
  log.scrollTop = 10;
  draw();
  assert.equal(log.scrollTop, 10);
  part.takeChat(chat([po(1, 'One'), po(2, 'Two')]));
  draw();
  assert.equal(log.scrollTop, 400);
});

test('drafts fill the question card once per visit, and each says why', () => {
  const { part } = rig();
  part.takeChat(chat([worca(2, 'Drafted.', { drafts: [{ question: 'when', option: 'Pickup', why: 'The label comes late.' }, { question: 'who', text: 'The shop' }] })]));
  const d = { picks: {}, texts: { when: 'old' }, drafted: {} };
  part.applyHelperDrafts(ROUND, d);
  assert.deepEqual(d, { picks: { when: 'Pickup' }, texts: { who: 'The shop' }, drafted: { when: 2, who: 2 } });
  assert.deepEqual([part.draftWhy(2, 'when'), part.draftWhy(2, 'who')], ['The label comes late.', '']);
  const cleared = { picks: {}, texts: {}, drafted: {} };
  part.applyHelperDrafts(ROUND, cleared);
  assert.deepEqual(cleared.picks, {}, 'a cleared draft stays cleared');
  part.reset();
  part.takeChat(chat([worca(2, 'Drafted.', { drafts: [{ question: 'when', option: 'Pickup' }] })]));
  part.applyHelperDrafts(ROUND, cleared);
  assert.deepEqual(cleared.picks, { when: 'Pickup' }, 'another visit fills it again');
});

test('a chat that could not be read offers Try again, never the starters', async () => {
  const { state, ui, open, lines, $ } = rig(feature({ helper: { answering: false, messages: 3 } }));
  open();
  const line = $('.req-help-unloaded');
  assert.equal($('.req-help-starters'), null);
  page.click(ui('helper-reload'));
  await page.settle();
  assert.equal(state.reads, 2);
  assert.notEqual($('.req-help-unloaded'), line, 'said again, so it is announced again');
  state.server = chat([po(1, 'One')]);
  page.click(ui('helper-reload'));
  await page.settle();
  assert.equal(lines()[0], '1');
});

test('Clear chat asks first; an archived feature reads only', async () => {
  const { state, ui, open, draw, $ } = rig();
  open(chat([po(1, 'One'), worca(2, 'Two')]));
  page.answers[`DELETE ${HELPER}`] = chat();
  page.window.confirm = () => false;
  page.click(ui('helper-more'));
  page.click(ui('helper-clear'));
  await page.settle();
  assert.deepEqual(page.sent('DELETE'), []);
  page.window.confirm = () => true;
  page.click(ui('helper-more'));
  page.click(ui('helper-clear'));
  await page.settle();
  assert.equal(page.sent('DELETE').length, 1);
  assert.notEqual($('.req-help-starters'), null);
  state.f = feature({ status: 'archived' });
  draw();
  assert.deepEqual([$('.req-help-starters'), $('.req-help-composer'), $('.req-help-archived') !== null], [null, null, true]);
});

test('a refusal from an earlier visit to the same feature is not shown', async () => {
  const { part, ui, type, open, draw, refusal } = rig();
  open(chat());
  type('Hello');
  const hold = held();
  page.answers[`POST ${HELPER}/messages`] = hold.route;
  page.click(ui('helper-send'));
  part.reset();
  part.takeChat(chat());
  draw();
  hold.give({ status: 502, body: { error: 'no answer' } });
  await page.settle();
  draw();
  assert.equal(refusal(), null);
});

test('Try again on an unread chat asks once at a time; the lines of the log are one node while they read the same', async () => {
  const { state, ui, open, draw, $ } = rig(feature({ helper: { answering: false, messages: 3 } }));
  open();
  const line = $('.req-help-unloaded');
  draw();
  assert.equal($('.req-help-unloaded'), line);
  const { reads } = state;
  const again = ui('helper-reload');
  page.click(again);
  page.click(again);
  assert.equal(state.reads, reads + 1);
  await page.settle();
});
