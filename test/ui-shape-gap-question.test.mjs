// test/ui-shape-gap-question.test.mjs — Shaper small runs slice 8 (D13): the Verifier's gap question
// (ui/public/shape/gap-question.mjs). One question per gap, three answers, a reason to ship with the gap, the new text to
// change the requirement, and one "Send answers". The stop is hand-built from the shared contract.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { buildGapQuestion } from '../ui/public/shape/gap-question.mjs';
import { describeStop } from '../src/shared/shape/stop-description.mjs';

const doms = [];
afterEach(() => { for (const d of doms.splice(0)) d.window.close(); });
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };

const WHY_PO = 'the export skips archived runs';
const WHY_UX = 'the list wraps onto two lines';
const STOP = {
  reason: 'check', run: null, node: 'n_verify', form: 'gaps', pick: 'fix', head: 'Verifier · 2 gaps found',
  text: `R-po-2: ${WHY_PO} and 1 more. No run is added until each gap is answered.`, findingsLine: '2 gaps open',
  gaps: [{ id: 'R-po-2', why: WHY_PO, text: 'People export every run' }, { id: 'R-ux-1', why: WHY_UX, text: 'The list is dense' }],
  answers: [
    { value: 'fix', label: 'Add a fix run', sub: 'One more run closes it, then the Verifier checks again' },
    { value: 'ship', label: 'Ship with the gap', sub: 'Say why it can ship as is' },
    { value: 'change', label: 'Change the requirement', sub: 'A change run builds the new text, then the Verifier checks it' },
  ],
  options: [{ value: 'answer', label: 'Send answers', sub: 'Every gap answered, then Worca adds the runs', go: 'Send answers', short: 'answered the gaps',
    payload: { decision: 'answer' } }],
};

function mount({ submit = async () => true, stop = STOP, describe = null, setup = null, why = undefined } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>');
  if (setup) setup(dom.window);
  doms.push(dom);
  const doc = dom.window.document;
  const host = doc.body.appendChild(doc.createElement('div'));
  const posts = [];
  host.appendChild(buildGapQuestion(doc, stop, { submit: (p) => { posts.push(p); return submit(p); }, ...(describe ? { describe } : {}),
    ...(why === undefined ? {} : { why }) }));
  const panel = host.querySelector('.qpanel[data-kind="gaps"]');
  assert.ok(panel, 'the panel is .qpanel[data-kind=gaps]');
  const blocks = () => [...panel.querySelectorAll('.qblock')];
  /** The elements matching `sel` of gap `i`: inside its block, or between it and the next one. */
  const under = (i, sel) => [...panel.querySelectorAll(sel)].filter((el) => {
    const mine = blocks()[i]; const next = blocks()[i + 1];
    return mine.contains(el) || (!!(mine.compareDocumentPosition(el) & 4) && (!next || (!next.contains(el) && !!(el.compareDocumentPosition(next) & 4))));
  });
  const shown = (els) => els.filter((el) => !el.closest('[hidden], .hidden'));
  const reasonOf = (i) => shown(under(i, 'input.input.input-sm'))[0] || null;
  const textOf = (i) => shown(under(i, 'textarea'))[0] || null;
  const pick = (i, value) => blocks()[i].querySelector(`.qopt[data-value="${value}"]`).click();
  const send = () => [...panel.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Send answers');
  const type = (field, value) => { field.value = value; field.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
  const picked = (i) => [...blocks()[i].querySelectorAll('.qopt[aria-pressed="true"]')].map((t) => t.dataset.value);
  return { dom, doc, host, panel, posts, blocks, under, reasonOf, textOf, pick, send, type, picked };
}

test('2 gaps give 2 questions of 3 answers each, Add a fix run preset, one Send answers and no fields', () => {
  const g = mount();
  assert.equal(g.blocks().length, 2);
  for (const [i, gap] of STOP.gaps.entries()) {
    const b = g.blocks()[i];
    assert.deepEqual([...b.querySelectorAll('.qopt .chat-q-opt-label')].map((x) => x.textContent), STOP.answers.map((a) => a.label));
    assert.deepEqual([...b.querySelectorAll('.qopt .chat-q-opt-sub')].map((x) => x.textContent), STOP.answers.map((a) => a.sub));
    assert.deepEqual([...b.querySelectorAll('.qopt[data-preset="1"]')].map((t) => t.dataset.value), ['fix']);
    assert.ok(b.textContent.includes(gap.id) && b.textContent.includes(gap.why), `${gap.id} names itself and its why`);
    assert.equal(g.reasonOf(i), null);
    assert.equal(g.textOf(i), null);
  }
  assert.equal([...g.panel.querySelectorAll('.btn-primary')].length, 1, 'one primary');
  assert.equal([...g.panel.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Send answers').length, 1);
  assert.equal(g.send().disabled, false, 'every gap is preset');
});

test('the why of each gap appears once', () => {
  const g = mount();
  for (const why of [WHY_PO, WHY_UX]) assert.equal(g.host.textContent.split(why).length - 1, 1, why);
});

test('Send posts the fix presets as they are', async () => {
  const g = mount();
  g.send().click();
  await flush();
  assert.deepEqual(g.posts, [{ decision: 'answer', answers: [{ id: 'R-po-2', answer: 'fix' }, { id: 'R-ux-1', answer: 'fix' }] }]);
});

test('Ship with the gap shows a reason input under that gap, and Send stays disabled while it is empty', async () => {
  const g = mount();
  g.pick(0, 'ship');
  const reason = g.reasonOf(0);
  assert.ok(reason, 'a reason input under R-po-2');
  assert.equal(g.reasonOf(1), null);
  assert.equal(reason.maxLength, 300);
  assert.equal(g.send().disabled, true);
  g.send().click();
  await flush();
  assert.deepEqual(g.posts, []);
  g.type(g.reasonOf(0), '   ');
  assert.equal(g.send().disabled, true, 'blank is empty');
  g.type(g.reasonOf(0), 'covered by a later feature');
  assert.equal(g.send().disabled, false);
  g.pick(0, 'fix');
  assert.equal(g.reasonOf(0), null, 'the field goes with the answer');
  assert.equal(g.send().disabled, false);
});

test('Change the requirement shows a textarea prefilled with the current text; Send needs a text', () => {
  const g = mount();
  g.pick(1, 'change');
  const area = g.textOf(1);
  assert.ok(area, 'a textarea under R-ux-1');
  assert.equal(area.value, 'The list is dense');
  assert.equal(g.textOf(0), null);
  g.type(area, '');
  assert.equal(g.send().disabled, true);
  g.type(g.textOf(1), 'The list shows one line per run');
  assert.equal(g.send().disabled, false);
});

test('Send posts exactly one answer per gap, in order, with the reason and the new text', async () => {
  const g = mount();
  g.pick(1, 'change');
  g.type(g.textOf(1), 'The list shows one line per run');
  g.pick(0, 'ship');
  g.type(g.reasonOf(0), 'covered by a later feature');
  assert.equal(g.textOf(1).value, 'The list shows one line per run', 'picking in one gap keeps the other\'s text');
  g.send().click();
  await flush();
  assert.deepEqual(g.posts, [{ decision: 'answer', answers: [
    { id: 'R-po-2', answer: 'ship', reason: 'covered by a later feature' },
    { id: 'R-ux-1', answer: 'change', text: 'The list shows one line per run' }] }]);
});

test('typing a, b or c in the reason or the text types: it never picks another answer', () => {
  const g = mount();
  g.pick(0, 'ship');
  g.pick(1, 'change');
  for (const [i, field, answer] of [[0, g.reasonOf(0), 'ship'], [1, g.textOf(1), 'change']]) {
    for (const key of ['a', 'b', 'c', 'A']) {
      const e = new g.dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      field.dispatchEvent(e);
      assert.equal(e.defaultPrevented, false, `${answer}: ${key}`);
    }
    assert.deepEqual(g.picked(i), [answer]);
    assert.deepEqual(g.picked(1 - i), [i === 0 ? 'change' : 'ship']);
  }
});

test('a refused answer shows the server\'s reason under the gap it names and keeps the answers', async () => {
  const refusal = 'R-ux-1 already reads that';
  const g = mount({ submit: async () => refusal });
  g.pick(1, 'change');
  g.send().click();
  await flush();
  assert.equal(g.posts.length, 1);
  const said = g.under(1, '.plan-err').filter((el) => el.textContent.includes(refusal) && !el.closest('[hidden], .hidden'));
  assert.equal(said.length, 1, 'under R-ux-1');
  assert.equal(g.host.textContent.split(refusal).length - 1, 1, 'said once');
  assert.equal(g.send().disabled, false, 'the person can answer again');
  assert.deepEqual(g.picked(1), ['change']);
  assert.equal(g.textOf(1).value, 'The list is dense');
});

// Slice 10 (R-po-5, D12): what Away mode already answered, and why a gap is held for the person.
const HELD_LINE = 'Held for you: the Verifier calls this a judgement call';
const AWAY_ROW = 'R-po-1 → fix · decided by Away mode';
const MIXED = { ...STOP, head: 'Verifier · 1 gap found', findingsLine: '1 gap open',
  gaps: [{ id: 'R-po-2', why: WHY_PO, text: 'People export every run', kind: 'judgement', hold: 'the Verifier calls this a judgement call' }],
  decided: [{ id: 'R-po-1', answer: 'fix', by: 'away' }] };
const reads = (root, text) => [...root.querySelectorAll('*')].filter((el) => el.textContent.replace(/\s+/g, ' ').trim() === text);

test('a stop with a decided gap shows one Away row above the questions and no answer buttons for it', async () => {
  const g = mount({ stop: MIXED });
  const rows = reads(g.host, AWAY_ROW);
  assert.ok(rows.length >= 1, `the row "${AWAY_ROW}"`);
  const meta = rows.filter((el) => el.classList.contains('meta'));
  assert.ok(meta.length, 'the row is .meta text');
  assert.equal(g.host.textContent.split('decided by Away mode').length - 1, 1, 'said once');
  assert.ok(meta[0].compareDocumentPosition(g.blocks()[0]) & 4, 'above the questions');
  assert.deepEqual(g.blocks().map((b) => b.dataset.q), ['R-po-2'], 'no answer buttons for R-po-1');
  g.send().click();
  await flush();
  assert.deepEqual(g.posts, [{ decision: 'answer', answers: [{ id: 'R-po-2', answer: 'fix' }] }]);
});

test('a held gap says why it is held, once, with that gap', () => {
  const g = mount({ stop: { ...MIXED, gaps: [MIXED.gaps[0], STOP.gaps[1]] } });
  assert.ok(reads(g.host, HELD_LINE).length >= 1, `the line "${HELD_LINE}"`);
  assert.equal(g.host.textContent.split('Held for you:').length - 1, 1, 'only the held kind has the line');
  assert.ok(g.under(0, '*').some((el) => el.textContent.replace(/\s+/g, ' ').trim() === HELD_LINE), 'with R-po-2');
});

test('a stop with no kind and nothing decided reads as before: no held line and no decided row', () => {
  const g = mount();
  assert.doesNotMatch(g.host.textContent, /Held for you|decided by/);
});

// ── Run 10 (D5, R-ux-6): with `describe` the question draws the stop anatomy: its main follows the picks and names them,
// off (aria-disabled) with its reason until every pick has its text. Without it, today's "Send answers" is unchanged.
/** The real description as step-card.mjs hands it over: `(picks) => description`. */
const described = (stop, { plain = false } = {}) => (picks) => describeStop(stop, { plain, picks });
function mountDescribed({ stop = STOP, plain = false, ...over } = {}) {
  const g = mount({ stop, describe: described(stop, { plain }), ...over });
  const main = () => g.panel.querySelector('.stopa-main');
  const then = () => g.panel.querySelector('.stopa-then')?.textContent ?? null;
  const press = () => { const b = main(); assert.ok(b, 'the described main button'); b.click(); };
  return { ...g, main, then, press };
}
/** Enter on a focused button: the keydown, then the click a browser makes of it. */
function pressEnter(g, el) {
  el.dispatchEvent(new g.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  el.click();
}
/** Chromium blurs a focused button the moment it is disabled; jsdom does not (rule: focus-after-disable). */
function blurOnDisable(win) {
  const proto = win.HTMLButtonElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'disabled');
  Object.defineProperty(proto, 'disabled', { configurable: true, get() { return desc.get.call(this); },
    set(v) { if (v) this.blur(); desc.set.call(this, v); } });
}
const WHY_FIRST = 'Why it can ship as is first';
const TEXT_FIRST = 'The requirement as it should read first';
const REASON = 'covered by a later feature';
const assertOn = (b, where) => {
  for (const a of ['aria-disabled', 'title', 'aria-description']) assert.equal(b.getAttribute(a), null, `${where}: ${a}`);
  assert.equal(b.disabled, false, where);
};

test('D5, described: the first paint names Worca\'s pick on one primary, with its Then and no other button', () => {
  const g = mountDescribed();
  assert.equal(g.main()?.textContent, 'Add 2 fix runs, then check again');
  assert.equal(g.then(), 'Then: the fix runs start without asking; the Verifier checks again.');
  assert.equal(g.panel.querySelectorAll('.btn-primary').length, 1);
  assert.equal(g.panel.querySelector('.btn-primary'), g.main());
  assert.equal(g.panel.querySelectorAll('.stopa-actions').length, 1);
  assert.equal(g.panel.querySelectorAll('.stopa-other').length, 0);
  assert.equal(g.send(), undefined, 'no "Send answers"');
  assert.ok(g.main().hasAttribute('data-qpanel-submit'), 'the focus rule still finds the main');
  assertOn(g.main(), 'every gap is preset');
});

test('described: the stop\'s text is the body line, once; the question adds no title of its own', () => {
  const g = mountDescribed();
  assert.equal([...g.panel.querySelectorAll('.qwhy')].filter((el) => el.textContent === STOP.text).length, 1, 'a .qwhy line carries the body');
  assert.equal(g.host.textContent.split(STOP.text).length - 1, 1);
  assert.equal(g.host.textContent.includes(STOP.head), false, 'the step head already carries the title');
  assert.equal(g.host.textContent.includes('Your turn:'), false);
  assert.equal(g.blocks().length, 2);
  for (const why of [WHY_PO, WHY_UX]) assert.ok(g.host.textContent.includes(why), why);
});

test('R-qa-7: mixed picks name the main', () => {
  const g = mountDescribed();
  g.pick(1, 'ship');
  g.type(g.reasonOf(1), REASON);
  assert.equal(g.main()?.textContent, 'Add 1 fix run, ship 1 gap, then check again');
  assert.equal(g.then(), 'Then: the fix run starts without asking; the Verifier checks again. The gap is listed at Ship with your reason.');
  g.pick(0, 'ship');
  g.type(g.reasonOf(0), REASON);
  assert.equal(g.main().textContent, 'Ship with 2 gaps');
  g.pick(0, 'change');
  assert.equal(g.main().textContent, 'Ship 1 gap, change R-po-2, then check again', 'the fix, ship, change order');
  g.pick(0, 'fix');
  g.pick(1, 'fix');
  assert.equal(g.main().textContent, 'Add 2 fix runs, then check again');
  assert.equal(g.panel.querySelectorAll('.stopa-main').length, 1, 'one main after every repaint');
  assert.equal(g.panel.querySelectorAll('.stopa-actions').length, 1);
});

test('D5, plain wording: a changed requirement is named without its id', () => {
  const g = mountDescribed({ plain: true });
  g.pick(0, 'change');
  assert.equal(g.main()?.textContent, 'Add 1 fix run, change the requirement, then check again');
  g.pick(1, 'change');
  assert.equal(g.main().textContent, 'Change 2 requirements, then check again');
});

test('R-ux-6 / R-qa-8: off until the reason is typed, with its reason', () => {
  const g = mountDescribed();
  g.pick(0, 'ship');
  const off = g.main();
  assert.equal(off?.getAttribute('aria-disabled'), 'true');
  assert.equal(off.disabled, false, 'never the disabled attribute');
  assert.notEqual(off.getAttribute('tabindex'), '-1', 'reachable by Tab');
  assert.equal(off.getAttribute('title'), WHY_FIRST);
  assert.equal(off.getAttribute('aria-description'), WHY_FIRST);
  assert.equal(g.then(), null, 'no Then line while off');
  assert.equal(g.host.textContent.includes(WHY_FIRST), false, 'no visible reason line');
  off.focus();
  assert.equal(g.doc.activeElement, off);
  g.type(g.reasonOf(0), '   ');
  assert.equal(g.main().getAttribute('aria-disabled'), 'true', 'blank is empty');
  g.type(g.reasonOf(0), REASON);
  assertOn(g.main(), 'the reason is typed');
  assert.ok(g.then(), 'the Then line is back');
});

test('D5, described: a blank new text keeps the main off with the change\'s reason; the first gap lacking its text decides', () => {
  const g = mountDescribed();
  g.pick(1, 'change');
  assert.ok(g.main(), 'the described main');
  assertOn(g.main(), 'the textarea is prefilled with the current text');
  g.type(g.textOf(1), '  ');
  assert.equal(g.main().getAttribute('title'), TEXT_FIRST);
  assert.equal(g.main().getAttribute('aria-description'), TEXT_FIRST);
  g.pick(0, 'ship');
  assert.equal(g.main().getAttribute('title'), WHY_FIRST, 'gap R-po-2 comes first');
  g.type(g.reasonOf(0), REASON);
  assert.equal(g.main().getAttribute('title'), TEXT_FIRST);
});

test('R-ux-6: off main swallows click and Enter, and keeps the focus', async () => {
  const g = mountDescribed();
  g.pick(0, 'ship');
  const off = g.main();
  assert.ok(off, 'the described main');
  off.focus();
  pressEnter(g, off);
  off.click();
  await flush();
  assert.deepEqual(g.posts, []);
  assert.equal(g.doc.activeElement, g.main());
});

test('described: posts today\'s body for fix, ship, change', async () => {
  const fix = mountDescribed();
  fix.press();
  await flush();
  assert.deepEqual(fix.posts, [{ decision: 'answer', answers: [{ id: 'R-po-2', answer: 'fix' }, { id: 'R-ux-1', answer: 'fix' }] }]);
  const both = mountDescribed();
  both.pick(1, 'change');
  both.type(both.textOf(1), 'The list shows   one line per run ');
  both.pick(0, 'ship');
  both.type(both.reasonOf(0), '  covered by a   later feature');
  both.press();
  await flush();
  assert.deepEqual(both.posts, [{ decision: 'answer', answers: [
    { id: 'R-po-2', answer: 'ship', reason: REASON },
    { id: 'R-ux-1', answer: 'change', text: 'The list shows one line per run' }] }]);
});

test('described: typing keeps focus in the field while the action row is rebuilt', () => {
  const g = mountDescribed();
  g.pick(0, 'ship');
  const reason = g.reasonOf(0);
  reason.focus();
  g.type(reason, 'c');
  g.type(reason, 'co');
  assert.equal(g.doc.activeElement, reason);
  assert.equal(g.reasonOf(0), reason, 'the field is not rebuilt');
});

test('described: a repaint carries the focus from the old main onto the new one, and moves it from nowhere else', () => {
  const g = mountDescribed();
  g.pick(0, 'ship');
  assert.ok(g.main(), 'the described main');
  g.main().focus();
  const reason = g.reasonOf(0);
  reason.value = REASON;
  reason.dispatchEvent(new g.dom.window.Event('input', { bubbles: true }));
  assert.equal(g.doc.activeElement, g.main(), 'the new main is focused');
  assert.equal(g.main().textContent, 'Add 1 fix run, ship 1 gap, then check again');
  const outside = g.doc.body.appendChild(g.doc.createElement('textarea'));
  outside.focus();
  g.type(reason, `${REASON}.`);
  assert.equal(g.doc.activeElement, outside);
});

test('described: while sending, the busy main carries no reason tooltip, keeps focus and posts once', async () => {
  let release;
  const g = mountDescribed({ setup: blurOnDisable, submit: () => new Promise((r) => { release = r; }) });
  assert.ok(g.main(), 'the described main');
  g.main().focus();
  g.press();
  await flush();
  const busy = g.main();
  assert.equal(busy.getAttribute('aria-busy'), 'true');
  assert.equal(busy.getAttribute('aria-disabled'), 'true');
  assert.equal(busy.disabled, false, 'Chromium blurs a disabled button');
  assert.equal(busy.getAttribute('title'), null, 'busy is not a blocked reason');
  assert.equal(busy.getAttribute('aria-description'), null);
  assert.equal(g.doc.activeElement, busy, 'it keeps the focus');
  busy.click();
  pressEnter(g, busy);
  await flush();
  assert.equal(g.posts.length, 1, 'a second press posts nothing');
  release('runs 2 and 3 clash in src/a.mjs');
  await flush();
  assert.equal(g.main().getAttribute('aria-busy'), null);
  assertOn(g.main(), 'answerable again after a refusal');
  assert.equal(g.doc.activeElement, g.main());
  assert.ok(g.host.textContent.includes('Not sent: runs 2 and 3 clash in src/a.mjs'));
});

test('described: a refusal shows under the gap it names and keeps the answers; setErrors still marks its gap', async () => {
  const refusal = 'R-ux-1 already reads that';
  const g = mountDescribed({ submit: async () => refusal });
  g.pick(1, 'change');
  g.press();
  await flush();
  assert.equal(g.posts.length, 1);
  assert.equal(g.under(1, '.plan-err').filter((el) => el.textContent.includes(refusal) && !el.closest('[hidden], .hidden')).length, 1);
  assertOn(g.main(), 'the person can answer again');
  assert.deepEqual(g.picked(1), ['change']);
  const marked = mountDescribed();
  marked.host.firstElementChild.setErrors([{ path: 'answers.R-po-2', message: 'R-po-2 has no answer yet' }]);
  assert.ok(marked.main(), 'the described main');
  assert.equal(marked.under(0, '.plan-err').filter((el) => !el.hidden && el.textContent === 'Not sent: R-po-2 has no answer yet').length, 1);
});

test('described: the Away rows and the held lines stay', () => {
  const g = mountDescribed({ stop: MIXED });
  assert.equal(g.main()?.textContent, 'Add 1 fix run, then check again');
  assert.ok(reads(g.host, AWAY_ROW).length >= 1);
  assert.ok(reads(g.host, HELD_LINE).length >= 1);
});

test('undescribed (flag off, or no description): today\'s "Send answers", really disabled, with no anatomy', () => {
  for (const describe of [null, () => null]) {
    const g = mount({ ...(describe ? { describe } : {}) });
    g.pick(0, 'ship');
    assert.equal(g.send().disabled, true);
    assert.equal(g.send().getAttribute('aria-disabled'), null);
    assert.equal(g.panel.querySelectorAll('.stopa-actions, .stopa-main, .stopa-then').length, 0);
  }
});

// ── Slice 11 (H1, D12): the open gaps stop says first why the Verifier runs ──────────────────────────────────────────
const WHY_RUNS = 'All runs are done, so the result is checked against the requirements.';
const times = (g, text) => g.host.textContent.split(text).length - 1;

test('H1: with `why`, the sentence is the first line of the stop, before its body, once', () => {
  for (const [name, g] of [['plain wording', mountDescribed({ why: true, plain: true })], ['technical', mountDescribed({ why: true })],
    ['with an Away row', mount({ stop: MIXED, describe: described(MIXED), why: true })]]) {
    const lines = [...g.panel.querySelectorAll('.qwhy')];
    assert.equal(lines[0].textContent, WHY_RUNS, `${name}: the first line`);
    assert.equal(lines[0].tagName, 'DIV', name);
    assert.equal(g.panel.firstElementChild, lines[0], `${name}: the panel's first child`);
    assert.equal(times(g, WHY_RUNS), 1, `${name}: once`);
    assert.equal(times(g, STOP.text), 1, `${name}: the body still shows once`);
  }
});

test('H1: the sentence stays once, and first, after a pick repaints the question', () => {
  const g = mountDescribed({ why: true });
  g.pick(0, 'ship');
  g.pick(0, 'fix');
  assert.equal(times(g, WHY_RUNS), 1);
  assert.equal(g.panel.firstElementChild.textContent, WHY_RUNS);
});

test('H1: without `why` (the run page) there is no sentence', () => {
  assert.equal(times(mountDescribed({ why: true }), WHY_RUNS), 1, 'the fixture: `why` draws it');
  for (const g of [mountDescribed(), mountDescribed({ why: false }), mount()]) assert.equal(times(g, WHY_RUNS), 0);
});

// ── Slice 12 (H9): a marked feature's Verifier question with the flag on hints "The criterion as it should read" ────────
test('H9: flag on and described, the change field\'s placeholder and name read "the criterion as it should read"; flag off, today\'s', () => {
  const on = mount({ describe: described(STOP), setup: (win) => { win.document.documentElement.dataset.flags = 'shaperSmallRuns'; } });
  on.pick(0, 'change');
  const text = on.textOf(0);
  assert.ok(text, 'the textarea shows');
  assert.equal(text.placeholder, 'The criterion as it should read');
  assert.equal(text.getAttribute('aria-label'), 'R-po-2: the criterion as it should read');
  const off = mount();
  off.pick(0, 'change');
  assert.equal(off.textOf(0).placeholder, 'The requirement as it should read', 'flag off: today');
  assert.equal(off.textOf(0).getAttribute('aria-label'), 'R-po-2: the requirement as it should read');
});
