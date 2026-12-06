import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFeatureRefreshBurst, SHAPE_FEATURE_BURST_MS } from '../ui/public/shape/feature-refresh-burst.mjs';

function setup(t, opts = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const burst = createFeatureRefreshBurst({ run: (ids) => calls.push(ids), ...opts });
  return { calls, burst };
}

test('T1: frames in one window fold into one run', (t) => {
  const { calls, burst } = setup(t);
  burst.add('A'); burst.add('A'); burst.add('A');
  t.mock.timers.tick(199);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [new Set(['A'])]);
});

test('T2: distinct ids are kept once each', (t) => {
  const { calls, burst } = setup(t);
  burst.add('A'); burst.add('B'); burst.add('A');
  t.mock.timers.tick(200);
  assert.deepEqual(calls, [new Set(['A', 'B'])]);
});

test('T3: a frame after the window starts a new pass', (t) => {
  const { calls, burst } = setup(t);
  burst.add('A'); t.mock.timers.tick(200);
  burst.add('B'); t.mock.timers.tick(200);
  assert.deepEqual(calls, [new Set(['A']), new Set(['B'])]);
});

test('T4: an id-less frame turns the window into "all", in either order', (t) => {
  const { calls, burst } = setup(t);
  burst.add('A'); burst.add(undefined); burst.add('B');
  t.mock.timers.tick(200);
  burst.add(null); burst.add('A');
  t.mock.timers.tick(200);
  assert.deepEqual(calls, [null, null]);
});

test('T5: the delay is the window, a function is read at open, a bad delay falls back', (t) => {
  const { calls, burst } = setup(t);
  assert.equal(SHAPE_FEATURE_BURST_MS, 200);
  burst.add('A'); t.mock.timers.tick(199);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  assert.equal(calls.length, 1);
  let ms = 50;
  const f = createFeatureRefreshBurst({ run: (i) => calls.push(i), delayMs: () => ms });
  f.add('X'); ms = 999; t.mock.timers.tick(50);
  assert.equal(calls.length, 2);
  for (const bad of [-1, NaN]) {
    const n = calls.length;
    const b = createFeatureRefreshBurst({ run: (i) => calls.push(i), delayMs: bad });
    b.add('Y'); t.mock.timers.tick(199);
    assert.equal(calls.length, n);
    t.mock.timers.tick(1);
    assert.equal(calls.length, n + 1);
  }
});

test('T6: the window is never extended', (t) => {
  const { calls, burst } = setup(t);
  burst.add('A'); t.mock.timers.tick(150);
  burst.add('B'); t.mock.timers.tick(50);
  assert.deepEqual(calls, [new Set(['A', 'B'])]);
  assert.equal(burst.pending(), false);
});

test('T7: a throwing run leaves the helper ready', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const seen = [];
  const burst = createFeatureRefreshBurst({ run: (ids) => { seen.push(ids); if (seen.length === 1) throw new Error('boom'); } });
  burst.add('A');
  assert.throws(() => t.mock.timers.tick(200), /boom/);
  assert.equal(burst.pending(), false);
  burst.add('C');
  assert.equal(burst.pending(), true);
  t.mock.timers.tick(200);
  assert.deepEqual(seen.filter((s) => s.size), [new Set(['A']), new Set(['C'])]);
});

function setupTrailing(t, opts = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const calls = [];
  const burst = createFeatureRefreshBurst({ run: (ids) => calls.push(ids), delayMs: 250, maxMs: 1000, ...opts });
  return { calls, burst };
}

test('T8: maxMs makes the window trailing', (t) => {
  const { calls, burst } = setupTrailing(t);
  burst.add('A'); t.mock.timers.tick(120);
  burst.poke(); t.mock.timers.tick(120);
  burst.add('B'); t.mock.timers.tick(120);
  burst.poke(); t.mock.timers.tick(120);
  burst.add('C');
  t.mock.timers.tick(249);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [new Set(['A', 'B', 'C'])]);
});

test('T9: the cap bounds a steady stream', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const at = [];
  const burst = createFeatureRefreshBurst({ run: () => at.push(Date.now() - t0), delayMs: 250, maxMs: 1000 });
  const t0 = Date.now();
  for (let i = 0; i < 25; i++) { burst.poke(); t.mock.timers.tick(100); }
  assert.deepEqual(at.slice(0, 2), [1000, 2000]);
  t.mock.timers.tick(250);
  assert.equal(at.length, 3);
});

test('T10: poke alone runs with an empty set; an id-less add makes it null', (t) => {
  const { calls, burst } = setupTrailing(t);
  burst.poke(); t.mock.timers.tick(250);
  burst.poke(); burst.add(undefined); t.mock.timers.tick(250);
  assert.deepEqual(calls, [new Set(), null]);
});

test('T11: maxMs as a function is read at open; a cap below the quiet period is raised', (t) => {
  let m = 600;
  const { calls, burst } = setupTrailing(t, { maxMs: () => m });
  burst.poke(); m = 5000;
  for (let i = 0; i < 5; i++) { t.mock.timers.tick(100); burst.poke(); }
  t.mock.timers.tick(100);
  assert.equal(calls.length, 1);
  const low = [];
  const b = createFeatureRefreshBurst({ run: () => low.push(1), delayMs: 250, maxMs: 10 });
  b.poke(); t.mock.timers.tick(249);
  assert.equal(low.length, 0);
  t.mock.timers.tick(1);
  assert.equal(low.length, 1);
});
