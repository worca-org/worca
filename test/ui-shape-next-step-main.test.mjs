// test/ui-shape-next-step-main.test.mjs — one next step per feature (D6, D12): the one main button both status heads
// paint (ui/public/shape/next-step-main.mjs paintNextMain) and what a press does per `go` (runNextMain).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';

const trackDom = useDomRelease(afterEach);
// Loaded inside each test, so each case fails on its own while the module is missing.
const load = () => import('../ui/public/shape/next-step-main.mjs');
const settle = () => new Promise((r) => setTimeout(r, 0));

const step = (main, over = {}) => ({ kind: 'stop', key: 'run-3', word: 'Needs you', title: 'Your turn: run 3 stopped', detail: 'Run 3 stopped', main, offReason: null, ...over });
const RESUME = step({ label: 'Resume run 3', value: 'resume', go: 'act', run: 3 });
const MARK = step({ label: 'Mark 2 requirements', value: 'mark', go: 'mark', run: null }, { kind: 'ship', key: 'ship' });
const ANSWER = step({ label: 'Answer 1 note', value: 'answer', go: 'answer', run: null }, { kind: 'ship', key: 'ship' });
const CREATE = step({ label: 'Create 3 PRs', value: 'create', go: 'create', run: null }, { kind: 'ship', key: 'ship' });
const OPEN = step({ label: 'Re-plan run 3 for the 2 failed checks', value: 'revise', go: 'stop', run: 3 });
const WHY = 'Waits for run 2 to finish';

function host() {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true })).window.document;
  const el = doc.body.appendChild(doc.createElement('div'));
  const buttons = () => [...el.querySelectorAll('button')];
  const error = () => [...el.querySelectorAll('p.run-status-err[role="alert"]')].filter((p) => !p.hidden && p.textContent).map((p) => p.textContent);
  return { doc, el, buttons, error };
}
/** A ctx that records every call, in order. */
function recorder(answer = { ok: true }) {
  const calls = [];
  const ctx = Object.fromEntries(['openShip', 'openCreate', 'act', 'openStop', 'addFixRuns'].map((k) => [k, (...a) => { calls.push([k, ...a]); return Promise.resolve(answer); }]));
  return { ctx, calls };
}

test('paintNextMain: one primary button with the step\'s label, the same node across repaints, so focus survives', async () => {
  const { paintNextMain } = await load();
  const h = host();
  const b = paintNextMain(h.el, MARK, {});
  assert.deepEqual(h.buttons(), [b]);
  assert.equal(b.textContent, 'Mark 2 requirements');
  assert.ok(b.classList.contains('btn') && b.classList.contains('btn-primary'), b.className);
  assert.equal(b.type, 'button');
  assert.equal(b.dataset.act, 'next-main');
  assert.equal(b.hasAttribute('aria-disabled'), false);
  assert.equal(b.disabled, false);
  b.focus();
  assert.equal(paintNextMain(h.el, MARK, {}), b);
  assert.deepEqual(h.buttons(), [b]);
  assert.equal(h.doc.activeElement, b);
  const relabelled = paintNextMain(h.el, CREATE, {});
  assert.deepEqual(h.buttons(), [relabelled]);
  assert.equal(relabelled.textContent, 'Create 3 PRs');
});

test('paintNextMain: hidden, or a step with no main, leaves no button in the host', async () => {
  const { paintNextMain } = await load();
  const h = host();
  for (const [name, painted, opts] of [
    ['hidden', RESUME, { hidden: true }],
    ['no main (a question no describer matches)', step(null), {}],
    ['paused', { kind: 'paused', key: null, word: 'Paused', title: null, detail: null, main: null, offReason: null }, {}],
    ['working', { kind: 'working', key: null, word: null, title: null, detail: null, main: null, offReason: null }, {}],
    ['no step', null, {}],
  ]) {
    assert.ok(paintNextMain(h.el, RESUME, {}), name);
    assert.equal(paintNextMain(h.el, painted, opts), null, name);
    assert.deepEqual(h.buttons(), [], name);
  }
});

test('paintNextMain: an off main is aria-disabled with the reason as tooltip and description, reachable, and a press does nothing', async () => {
  const { paintNextMain } = await load();
  const h = host();
  let pressed = 0;
  const off = { ...RESUME, offReason: WHY };
  const b = paintNextMain(h.el, off, { onPress: () => { pressed += 1; } });
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  assert.equal(b.getAttribute('title'), WHY);
  assert.equal(b.getAttribute('aria-description'), WHY);
  assert.equal(b.disabled, false, 'it stays reachable by Tab');
  assert.notEqual(b.getAttribute('tabindex'), '-1');
  b.click();
  await settle();
  assert.equal(pressed, 0);
  assert.equal(h.el.textContent.includes(WHY), false, 'no visible reason line');
  const on = paintNextMain(h.el, RESUME, { onPress: () => { pressed += 1; } });
  assert.deepEqual([on.hasAttribute('aria-disabled'), on.hasAttribute('title'), on.hasAttribute('aria-description')], [false, false, false]);
  on.click();
  await settle();
  assert.equal(pressed, 1);
});

test('paintNextMain: a press is busy; a refusal shows in an alert line and the button works again; the next press clears it', async () => {
  const { paintNextMain } = await load();
  const h = host();
  const pending = [];
  const got = [];
  const onPress = (s, btn) => { got.push([s, btn]); return new Promise((resolve) => pending.push(resolve)); };
  const b = paintNextMain(h.el, RESUME, { onPress });
  b.click();
  await settle();
  assert.deepEqual(got, [[RESUME, b]], 'onPress gets the step and the button');
  assert.equal(b.getAttribute('aria-busy'), 'true');
  b.click();
  await settle();
  assert.equal(got.length, 1, 'one press at a time');
  pending.shift()({ ok: false, error: 'Run 3 is already going' });
  await settle();
  assert.deepEqual(h.error(), ['Run 3 is already going']);
  assert.equal(b.hasAttribute('aria-busy'), false);
  assert.equal(b.disabled, false);
  assert.equal(h.el.querySelector('p.run-status-err').parentElement, b.parentElement, 'beside the button');
  b.click();
  await settle();
  assert.deepEqual(h.error(), [], 'the next press clears the line');
  pending.shift()({ ok: true });
  await settle();
  assert.deepEqual(h.error(), []);
  assert.equal(b.hasAttribute('aria-busy'), false);
});

test('runNextMain: each `go` calls its own way in; only `act` posts', async () => {
  const { runNextMain } = await load();
  const btn = {};
  for (const [name, painted, expected] of [
    ['mark', MARK, [['openShip', 'mark']]],
    ['answer', ANSWER, [['openShip', 'answer']]],
    ['create', CREATE, [['openCreate', btn]]],
    ['a question stop', OPEN, [['openStop', 'run-3']]],
    ['a stopped run', RESUME, [['act', 'resume', { index: 3 }]]],
    ['a held run', step({ label: 'Start run 2 now', value: 'start', go: 'act', run: 2 }, { key: 'run-2' }), [['act', 'start', null]]],
    ['the Verifier', step({ label: 'Run the Verifier check again', value: 'resume', go: 'act', run: null }, { key: 'verifier' }), [['act', 'resume', null]]],
  ]) {
    const { ctx, calls } = recorder();
    await runNextMain(painted, btn, ctx);
    assert.deepEqual(calls, expected, name);
  }
});

test('a press on the painted head: a refused feature action shows its text, and nothing else is called', async () => {
  const { paintNextMain, runNextMain } = await load();
  const h = host();
  const { ctx, calls } = recorder({ ok: false, error: 'the run is not stopped' });
  const b = paintNextMain(h.el, RESUME, { onPress: (s, btn) => runNextMain(s, btn, ctx) });
  b.click();
  await settle(); await settle();
  assert.deepEqual(calls, [['act', 'resume', { index: 3 }]]);
  assert.deepEqual(h.error(), ['the run is not stopped']);
});

// Slice 16 (D10): the fix stage's main adds the runs.
const FIX_RUNS = step({ label: 'Add 1 fix run, then check again', value: 'fix-runs', go: 'fix-runs', run: null }, { kind: 'ship', key: 'ship' });

test('s16 runNextMain: go fix-runs calls ctx.addFixRuns once and nothing else', async () => {
  const { runNextMain } = await load();
  const { ctx, calls } = recorder();
  assert.deepEqual(await runNextMain(FIX_RUNS, {}, ctx), { ok: true });
  assert.deepEqual(calls, [['addFixRuns']]);
});

test('s16: a refused add on the painted head shows its text', async () => {
  const { paintNextMain, runNextMain } = await load();
  const h = host();
  const { ctx, calls } = recorder({ ok: false, error: 'note 1 is not set to Fix now' });
  const b = paintNextMain(h.el, FIX_RUNS, { onPress: (s, btn) => runNextMain(s, btn, ctx) });
  assert.equal(b.textContent, 'Add 1 fix run, then check again');
  b.click();
  await settle(); await settle();
  assert.deepEqual(calls, [['addFixRuns']]);
  assert.deepEqual(h.error(), ['note 1 is not set to Fix now']);
});
