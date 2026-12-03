// test/ui-shape-stop-anatomy.test.mjs — the action row of a described stop (ui/public/shape/stop-anatomy.mjs): the Then
// line, at most one other button, one main button, an off main that says why, and the row's CSS.
// The module is imported inside each test, so each behaviour fails on its own until it exists.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { answerFieldOpen, questionFocusTarget } from '../ui/public/shape/step-card.mjs';

const trackDom = useDomRelease(afterEach);
const load = () => import('../ui/public/shape/stop-anatomy.mjs');

const THEN = 'the Planner rewrites the plan, then the run builds.';
const REASON = 'Blocked: 2 to mark, 1 note to answer';
const DESC = Object.freeze({
  key: 'plan-check',
  title: 'Your turn: run 3\'s plan failed 2 of 5 checks',
  main: { label: 'Re-plan run 3 for the 2 failed checks', value: 'revise' },
  then: THEN,
  other: { label: 'Build run 3\'s plan as it is', value: 'approve' },
  offReason: null,
});

/** The row for `desc`, mounted in a shown question panel, with its clicks recorded. */
async function mount(desc = DESC, { more = null } = {}) {
  const { renderStopActions } = await load();
  const dom = trackDom(new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true }));
  const doc = dom.window.document;
  const root = doc.body.appendChild(doc.createElement('div'));
  const panel = root.appendChild(doc.createElement('div'));
  panel.className = 'qpanel';
  const clicks = [];
  const row = renderStopActions(doc, desc, { onMain: () => clicks.push('main'), onOther: () => clicks.push('other'),
    ...(more ? { more: more(doc) } : {}) });
  panel.appendChild(row);
  return { doc, root, panel, row, clicks, $: (s) => row.querySelector(s), $$: (s) => [...row.querySelectorAll(s)] };
}

test('the action row lists the Then line, the other button and the main button, in that order', async () => {
  const { row } = await mount();
  assert.equal(row.tagName, 'DIV');
  assert.ok(row.classList.contains('plan-actions'), 'the foot the focus rule reads');
  assert.ok(row.classList.contains('stopa-actions'));
  assert.deepEqual([...row.children].map((c) => `${c.tagName.toLowerCase()}.${[...c.classList].sort().join('.')}`),
    ['p.stopa-then', 'button.btn.btn-quiet.stopa-other', 'button.btn.btn-primary.stopa-main']);
});

test('the Then line is a class-less strong "Then:", a space and the sentence', async () => {
  const { $ } = await mount();
  const then = $('.stopa-then');
  assert.equal(then.textContent, `Then: ${THEN}`);
  const strong = then.firstElementChild;
  assert.equal(strong.tagName, 'STRONG');
  assert.equal(strong.textContent, 'Then:');
  assert.equal(strong.hasAttribute('class'), false);
});

test('main and other are named by their labels; each click calls its own handler once', async () => {
  const { $, clicks } = await mount();
  const main = $('.stopa-main');
  const other = $('.stopa-other');
  assert.equal(main.textContent, DESC.main.label);
  assert.equal(other.textContent, DESC.other.label);
  assert.deepEqual([main.type, other.type], ['button', 'button']);
  assert.equal(main.hasAttribute('aria-disabled'), false, 'on: nothing says off');
  assert.equal(main.hasAttribute('title'), false);
  assert.equal(main.hasAttribute('aria-description'), false);
  main.click();
  assert.deepEqual(clicks, ['main']);
  other.click();
  assert.deepEqual(clicks, ['main', 'other']);
});

test('a missing part is not drawn: no Then line for an empty then, and no other button for a null other', async () => {
  const noThen = await mount({ ...DESC, then: '' });
  assert.equal(noThen.$('.stopa-then'), null);
  assert.equal(noThen.$$('button').length, 2);
  const noOther = await mount({ ...DESC, other: null });
  assert.equal(noOther.$('.stopa-other'), null);
  assert.equal(noOther.$$('button').length, 1);
  assert.equal(noOther.$$('.stopa-main').length, 1);
});

test('there is never more than one other button', async () => {
  const { $$ } = await mount();
  assert.equal($$('.stopa-other').length, 1);
  assert.equal($$('button').length, 2);
  assert.equal($$('.btn-primary').length, 1);
});

test('R-qa-10: an off main is aria-disabled with its reason as tooltip and aria-description, posts nothing and has no Then line', async () => {
  const { doc, row, $, clicks } = await mount({ ...DESC, offReason: REASON });
  const main = $('.stopa-main');
  assert.equal(main.getAttribute('aria-disabled'), 'true');
  assert.equal(main.getAttribute('title'), REASON);
  assert.equal(main.getAttribute('aria-description'), REASON);
  assert.equal(main.hasAttribute('disabled'), false, 'never the disabled attribute');
  assert.equal(main.disabled, false);
  assert.equal($('.stopa-then'), null, 'no Then line while off');
  assert.equal(row.textContent.includes(REASON), false, 'no visible reason line');
  main.click();
  assert.deepEqual(clicks, []);
  assert.notEqual(main.getAttribute('tabindex'), '-1', 'it stays in the tab order');
  main.focus();
  assert.equal(doc.activeElement, main);
  $('.stopa-other').click();
  assert.deepEqual(clicks, ['other'], 'the other button still answers');
});

test('a null main draws no primary and marks the row data-no-primary, so the host draws no Answer as one', async () => {
  const { root, row, $, $$ } = await mount({ ...DESC, main: null });
  assert.equal($('.stopa-main'), null);
  assert.equal($$('.btn-primary').length, 0);
  assert.equal(row.hasAttribute('data-no-primary'), true);
  assert.equal(answerFieldOpen(root), true);
  const on = await mount();
  assert.equal(on.row.hasAttribute('data-no-primary'), false);
  assert.equal(answerFieldOpen(on.root), false);
});

test('keyboard: Tab reaches the other button, then the main one; the focus rule lands on the main one', async () => {
  const { doc, root, $, $$ } = await mount();
  assert.deepEqual($$('button, [tabindex]').map((b) => b.className.split(/\s+/).find((c) => c.startsWith('stopa-'))), ['stopa-other', 'stopa-main']);
  for (const b of $$('button')) {
    assert.notEqual(b.getAttribute('tabindex'), '-1', b.className);
    b.focus();
    assert.equal(doc.activeElement, b);
  }
  assert.equal(questionFocusTarget(root), $('.stopa-main'));
});

test('R-arch-12: the row emits only its four stopa- classes and the shared foot and button classes', async () => {
  const allowed = new Set(['plan-actions', 'btn', 'btn-primary', 'btn-quiet', 'stopa-actions', 'stopa-then', 'stopa-main', 'stopa-other']);
  for (const desc of [DESC, { ...DESC, offReason: REASON }, { ...DESC, main: null }]) {
    const { row } = await mount(desc);
    const emitted = [row, ...row.querySelectorAll('*')].flatMap((el) => [...el.classList]);
    assert.deepEqual(emitted.filter((c) => !allowed.has(c)), []);
  }
});

test('css: the row wraps to the end with an 8px gap; the Then line takes the room left of the buttons in --ink-2', () => {
  const css = ['ask/ask-cards.css', 'shape/shape-it.css'].map((f) => readFileSync(new URL(`../ui/public/${f}`, import.meta.url), 'utf8')).join('\n');
  const rules = cssRules(css).filter((r) => !r.media);
  /** The declarations of the rules whose selector ends in `cls`. */
  const declsFor = (cls) => Object.fromEntries(rules
    .filter((r) => r.sel.split(',').some((s) => s.trim().endsWith(`.${cls}`)))
    .flatMap((r) => r.body.split(';').map((d) => d.trim()).filter(Boolean)
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()])));
  // The row is the shared foot (.plan-actions: flex, wrap, 8px gap) plus its own end alignment.
  const row = { ...declsFor('plan-actions'), ...declsFor('stopa-actions') };
  assert.deepEqual([row.display, row['flex-wrap'], row['justify-content'], row.gap], ['flex', 'wrap', 'flex-end', '8px']);
  const then = declsFor('stopa-then');
  assert.match(then.flex || '', /^1 1 16em$/);
  assert.match(then['min-width'] || '', /^0(?:px)?$/);
  assert.equal(then.color, 'var(--ink-2)');
});

// ── slice 9: the step stops: an off other button, and the card's ⋯ at the end of the row ─────────────────────────────
const OFF_OTHER = { label: 'Agree 16 requirements', value: 'approve', offReason: '1 requirement has no example yet: ask for changes' };
const dots = (doc) => {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-quiet btn-icon plan-more';
  return b;
};

test('R-arch-10: an off other button is aria-disabled with its reason as tooltip and aria-description, stays in the Tab order and posts nothing', async () => {
  const { doc, row, $, clicks } = await mount({ ...DESC, other: OFF_OTHER });
  const other = $('.stopa-other');
  assert.equal(other.textContent, OFF_OTHER.label);
  assert.equal(other.getAttribute('aria-disabled'), 'true');
  assert.equal(other.getAttribute('title'), OFF_OTHER.offReason);
  assert.equal(other.getAttribute('aria-description'), OFF_OTHER.offReason);
  assert.equal(other.hasAttribute('disabled'), false, 'never the disabled attribute');
  assert.notEqual(other.getAttribute('tabindex'), '-1');
  other.focus();
  assert.equal(doc.activeElement, other);
  assert.equal(row.textContent.includes(OFF_OTHER.offReason), false, 'no visible reason line');
  other.click();
  assert.deepEqual(clicks, []);
  const main = $('.stopa-main');
  assert.equal(main.hasAttribute('aria-disabled'), false, 'the main is still on');
  assert.equal(main.hasAttribute('title'), false);
  main.click();
  assert.deepEqual(clicks, ['main']);
});

test('D4: the Then line goes only while the main button is off: an off other keeps it', async () => {
  const { $ } = await mount({ ...DESC, other: OFF_OTHER });
  assert.equal($('.stopa-other').getAttribute('aria-disabled'), 'true');
  assert.equal($('.stopa-then')?.textContent, `Then: ${THEN}`);
});

test('R-arch-10: the card\'s ⋯ (`more`) is appended after the main button; a row with no main keeps data-no-primary with it', async () => {
  const { row, $ } = await mount(DESC, { more: dots });
  assert.equal(row.lastElementChild, $('.plan-more'));
  assert.equal($('.plan-more').previousElementSibling, $('.stopa-main'));
  const noMain = await mount({ ...DESC, main: null }, { more: dots });
  assert.equal(noMain.row.lastElementChild, noMain.$('.plan-more'));
  assert.equal(noMain.row.hasAttribute('data-no-primary'), true);
  assert.equal(answerFieldOpen(noMain.root), true);
});
