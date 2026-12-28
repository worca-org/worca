import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runElapsedMs, runHeadlineMs } from '../src/shared/run-elapsed.mjs';

test('runElapsedMs: null without a figure; folded value when parked; adds the tail only when live', () => {
  assert.equal(runElapsedMs(null), null);
  assert.equal(runElapsedMs({}), null);
  assert.equal(runElapsedMs({ elapsedMs: null, totalActiveMs: 9000 }), null);
  assert.equal(runElapsedMs({ elapsedMs: 0, elapsedSince: null }), null);
  assert.equal(runElapsedMs({ elapsedMs: 5000, elapsedSince: null }, { now: 99_000, live: true }), 5000);
  assert.equal(runElapsedMs({ elapsedMs: 0, elapsedSince: 1000 }), 0);
  assert.equal(runElapsedMs({ elapsedMs: 5000, elapsedSince: 1000 }, { now: 4000, live: true }), 8000);
  assert.equal(runElapsedMs({ elapsedMs: 5000, elapsedSince: 1000 }, { now: 4000 }), 5000);
  assert.equal(runElapsedMs({ elapsedMs: 5000, elapsedSince: 9000 }, { now: 4000, live: true }), 5000);
});

test('runHeadlineMs: elapsed wins; falls back to totalActiveMs; null when neither', () => {
  assert.equal(runHeadlineMs({ elapsedMs: 5000, totalActiveMs: 9000 }), 5000);
  assert.equal(runHeadlineMs({ elapsedMs: 5000, elapsedSince: 1000, totalActiveMs: 9000 }, { now: 2000, live: true }), 6000);
  assert.equal(runHeadlineMs({ elapsedMs: null, totalActiveMs: 9000 }), 9000);
  assert.equal(runHeadlineMs({ totalActiveMs: 9000 }), 9000);
  assert.equal(runHeadlineMs({ totalActiveMs: 0 }), 0);
  assert.equal(runHeadlineMs({}), null);
  assert.equal(runHeadlineMs(undefined), null);
});
