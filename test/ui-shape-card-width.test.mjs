// test/ui-shape-card-width.test.mjs — the one 520px card rule (ui/public/shape/card-width.mjs, flag shaperSmallRuns):
// the card's clientWidth now and on each size change, never a width of 0 (a detached card). A pure module in its own
// JSDOM, no app boot.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// Loaded per test, so each test reports the missing module itself.
const cardWidth = () => import('../ui/public/shape/card-width.mjs');

const hadObserver = Object.hasOwn(globalThis, 'ResizeObserver');
const realObserver = globalThis.ResizeObserver;
afterEach(() => { if (hadObserver) globalThis.ResizeObserver = realObserver; else delete globalThis.ResizeObserver; });

/** A card whose clientWidth the test sets, with a ResizeObserver the test fires (the observed content box is narrower
 *  than clientWidth, as under the card's padding: the rule reads clientWidth). `where`: which object holds it. */
function mount({ width = 0, where = 'both' } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>');
  const doc = dom.window.document;
  const observers = [];
  class Observer {
    constructor(cb) { this.cb = cb; this.targets = new Set(); observers.push(this); }
    observe(el) { this.targets.add(el); }
    unobserve(el) { this.targets.delete(el); }
    disconnect() { this.targets.clear(); }
  }
  delete globalThis.ResizeObserver;
  if (where === 'both' || where === 'window') dom.window.ResizeObserver = Observer;
  if (where === 'both' || where === 'global') globalThis.ResizeObserver = Observer;
  const card = doc.body.appendChild(doc.createElement('div'));
  let now = width;
  Object.defineProperty(card, 'clientWidth', { configurable: true, get: () => now });
  const seen = [];
  return {
    doc, card, seen,
    onWidth: (w) => seen.push(w),
    resize(w) {
      now = w;
      const watching = observers.filter((o) => o.targets.has(card));
      assert.ok(watching.length, 'the card\'s size is watched');
      for (const o of watching) o.cb([{ target: card, contentRect: { width: Math.max(0, w - 32) } }], o);
    },
  };
}

test('R-qa-6: a narrow card is one of 520px or less', async () => {
  const { NARROW_CARD_MAX } = await cardWidth();
  assert.equal(NARROW_CARD_MAX, 520);
});

test('R-qa-6: it reports the card\'s clientWidth now and again on each size change: 520, then 521', async () => {
  const { watchCardWidth } = await cardWidth();
  const m = mount({ width: 520 });
  watchCardWidth(m.doc, m.card, m.onWidth);
  assert.deepEqual(m.seen, [520]);
  m.resize(521);
  assert.deepEqual(m.seen, [520, 521]);
  m.resize(520);
  assert.deepEqual(m.seen, [520, 521, 520]);
});

test('it skips a width of 0 or less, and reports the real width when the observer delivers it', async () => {
  const { watchCardWidth } = await cardWidth();
  const m = mount({ width: 0 });
  watchCardWidth(m.doc, m.card, m.onWidth);
  assert.deepEqual(m.seen, [], 'a detached card');
  m.resize(500);
  m.resize(0);
  m.resize(-1);
  assert.deepEqual(m.seen, [500]);
});

test('it takes the observer from the document\'s window, else from the global', async () => {
  const { watchCardWidth } = await cardWidth();
  for (const where of ['window', 'global']) {
    const m = mount({ width: 800, where });
    watchCardWidth(m.doc, m.card, m.onWidth);
    m.resize(360);
    assert.deepEqual(m.seen, [800, 360], where);
  }
});

test('without a ResizeObserver it reports the width once; without a card it does nothing', async () => {
  const { watchCardWidth } = await cardWidth();
  const m = mount({ width: 800, where: 'none' });
  watchCardWidth(m.doc, m.card, m.onWidth);
  assert.deepEqual(m.seen, [800]);
  for (const card of [null, undefined]) watchCardWidth(m.doc, card, m.onWidth);
  assert.deepEqual(m.seen, [800]);
});
