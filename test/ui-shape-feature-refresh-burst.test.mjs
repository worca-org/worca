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
