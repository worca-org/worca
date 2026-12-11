// test/ui-chat-widget-size.test.mjs — the cards' three heights (chat widgets fixes C14, D13): `sizeFor` picks the
// smallest size that holds a card, `fitCard` measures a card once per key (none while it is not laid out), and a run's
// card is keyed by `runCardShape`, which leaves out what moves every second (the clock, what an agent does).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { CARD_HEIGHTS, sizeFor, fitCard, forgetFit } from '../ui/public/chat/widget-size.mjs';
import { runCardShape } from '../ui/public/chat/run-card-view.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const card = () => doc.createElement('section');
/** A fake layout: the card's content height, and the height the size's floor gives it (as `min-height` would). */
function layout(content) {
  const st = { content, reads: 0 };
  st.measure = (el) => {
    st.reads += 1;
    if (st.content === 0) return 0;
    const floor = CARD_HEIGHTS[el.getAttribute('data-size') || 's'];
    return Math.max(floor, st.content);
  };
  return st;
}

test('sizeFor: the smallest size whose height holds the card; Large over Large', () => {
  // Large holds the proof's card that waits on a person (406px measured, chat widgets fixes Verification 2).
  assert.deepEqual([0, 136, 137, 256, 257, 406, 408, 500].map(sizeFor), ['s', 's', 'm', 'm', 'l', 'l', 'l', 'l']);
  assert.equal(CARD_HEIGHTS.l, 408);
});

test('the tokens of shell/self-hosted.css are CARD_HEIGHTS', () => {
  const style = readStyleCss();
  const tok = (n) => Number(style.match(new RegExp(`--h-widget-${n}:(\\d+)px;`))[1]);
  assert.deepEqual({ s: tok('s'), m: tok('m'), l: tok('l') }, CARD_HEIGHTS);
  assert.ok(CARD_HEIGHTS.s < CARD_HEIGHTS.m && CARD_HEIGHTS.m < CARD_HEIGHTS.l);
});

test('fitCard: sizes once per key, and an equal key reads no layout', () => {
  const el = card();
  const lay = layout(200);
  fitCard(el, { key: 'a', measure: lay.measure });
  assert.equal(el.getAttribute('data-size'), 'm');
  const reads = lay.reads;
  assert.ok(reads >= 1);
  lay.content = 300;
  fitCard(el, { key: 'a', measure: lay.measure });
  assert.equal(lay.reads, reads, 'an equal key: no read');
  assert.equal(el.getAttribute('data-size'), 'm', 'and no write');
  fitCard(el, { key: 'b', measure: lay.measure });
  assert.equal(el.getAttribute('data-size'), 'l');
});

test('fitCard: a new key without grow may shrink; with grow it never does', () => {
  const el = card();
  const lay = layout(300);
  fitCard(el, { key: 'a', measure: lay.measure });
  assert.equal(el.getAttribute('data-size'), 'l');
  lay.content = 100;
  fitCard(el, { key: 'b', measure: lay.measure, grow: true });
  assert.equal(el.getAttribute('data-size'), 'l', 'grow: never smaller than the last size');
  lay.content = 250;
  fitCard(el, { key: 'c', measure: lay.measure, grow: true });
  assert.equal(el.getAttribute('data-size'), 'l');
  fitCard(el, { key: 'd', measure: lay.measure });
  assert.equal(el.getAttribute('data-size'), 'm', 'a new key without grow is measured at Small again');
  lay.content = 100;
  fitCard(el, { key: 'e', measure: lay.measure });
  assert.equal(el.getAttribute('data-size'), 's');
  // grow holds even where the measure ignores the floor (a card whose sheet has not applied its size yet).
  const raw = card();
  fitCard(raw, { key: 'a', measure: () => 300 });
  fitCard(raw, { key: 'b', measure: () => 90, grow: true });
  assert.equal(raw.getAttribute('data-size'), 'l');
  // grow from Small: the card grows with what it holds.
  lay.content = 280;
  fitCard(el, { key: 'f', measure: lay.measure, grow: true });
  assert.equal(el.getAttribute('data-size'), 'l');
});

test('fitCard: a measure of 0 (not laid out) writes no size and keeps no key', () => {
  const el = card();
  const lay = layout(0);
  const records = [];
  const mo = new doc.defaultView.MutationObserver((rs) => records.push(...rs));
  doc.body.append(el);
  mo.observe(el, { attributes: true });
  fitCard(el, { key: 'a', measure: lay.measure });
  assert.equal(el.hasAttribute('data-size'), false);
  assert.equal(lay.reads, 1, 'one read, nothing written before it');
  records.push(...mo.takeRecords());
  assert.deepEqual(records, [], 'a card that is not laid out gets no write');
  lay.content = 300;
  fitCard(el, { key: 'a', measure: lay.measure });
  assert.equal(el.getAttribute('data-size'), 'l', 'the same key is measured once the card is laid out');
  // A card already sized keeps its size while it is not laid out.
  lay.content = 0;
  fitCard(el, { key: 'b', measure: lay.measure });
  assert.equal(el.getAttribute('data-size'), 'l');
  mo.disconnect();
  el.remove();
});

test('fitCard: a card at Small already is measured once and written once at most', () => {
  const el = card();
  const lay = layout(120);
  const records = [];
  const mo = new doc.defaultView.MutationObserver((rs) => records.push(...rs));
  doc.body.append(el);
  mo.observe(el, { attributes: true });
  fitCard(el, { key: 'a', measure: lay.measure });
  assert.equal(el.getAttribute('data-size'), 's');
  fitCard(el, { key: 'b', measure: lay.measure });
  assert.equal(el.getAttribute('data-size'), 's');
  records.push(...mo.takeRecords());
  mo.disconnect();
  assert.equal(records.length, 1, 'only the first write: an equal size is never written again');
  el.remove();
});

test('forgetFit: the next fit measures again, whatever its key', () => {
  const el = card();
  const lay = layout(100);
  fitCard(el, { key: 'a', measure: lay.measure });
  const reads = lay.reads;
  forgetFit(el);
  lay.content = 300;
  fitCard(el, { key: 'a', measure: lay.measure });
  assert.ok(lay.reads > reads);
  assert.equal(el.getAttribute('data-size'), 'l');
});

test('runCardShape: the clock and what an agent does are not in it; a new wait text, file or title is', () => {
  const base = {
    state: 'working', word: 'Working', sub: 'Plan · 2 of 5 tasks', changes: null,
    line: { steps: [{ id: 'a' }, { id: 'b' }] }, clock: { ms: 1000, since: 5 },
    wait: { kind: 'ask', title: 'A question', text: 'Which one?' }, strip: ['done', 'work'],
    agents: [{ name: 'Plan', doing: 'reading a.mjs' }], more: '', file: { name: 'plan.md', path: 'plan.md' },
    result: null,
  };
  const opts = { title: 'Build it', folded: false };
  const same = runCardShape({ ...base, clock: { ms: 99000, since: 70 }, agents: [{ name: 'Plan', doing: 'writing b.mjs', idle: true }] }, opts);
  assert.equal(runCardShape(base, opts), same);
  assert.notEqual(runCardShape({ ...base, wait: { ...base.wait, text: 'Which two?' } }, opts), same);
  assert.notEqual(runCardShape({ ...base, file: { name: 'other.md', path: 'other.md' } }, opts), same);
  assert.notEqual(runCardShape(base, { ...opts, title: 'Build it again' }), same);
  assert.notEqual(runCardShape(base, { ...opts, folded: true }), same);
  assert.notEqual(runCardShape({ ...base, agents: [...base.agents, { name: 'Review', doing: 'x' }] }, opts), same, 'the rows\' count');
  assert.notEqual(runCardShape({ ...base, state: 'needs-you' }, opts), same);
  assert.notEqual(runCardShape({ ...base, word: 'Reviewing at Review' }, opts), same, 'the word');
  assert.notEqual(runCardShape({ ...base, sub: 'Plan · 3 of 5 tasks, and a longer line' }, opts), same, 'the line under it');
  assert.notEqual(runCardShape({ ...base, more: '+2' }, opts), same, 'the +N of a fold');
  assert.notEqual(runCardShape({ ...base, line: null }, opts), same, 'the line\'s presence');
  assert.notEqual(runCardShape({ ...base, strip: ['done'] }, opts), same, 'the strip\'s length');
  assert.notEqual(runCardShape({ ...base, changes: { files: 2, added: 3, removed: 1 } }, opts), same, 'the change line');
  assert.notEqual(runCardShape({ ...base, wait: null, result: { act: { id: 'create-pr', label: 'Create PR' } } }, opts),
    runCardShape({ ...base, wait: null, result: { act: { id: 'open', label: 'Open' } } }, opts), 'the action\'s id');
  assert.equal(typeof runCardShape(null, {}), 'string', 'a card with no facts yet');
});
