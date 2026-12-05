// test/ui-log-batch.test.mjs
// ui/public/log-batch.mjs — a lazily loaded run's log lines slot in around the lines the page already holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeLogBatch } from '../ui/public/log-batch.mjs';

const ids = (recs) => recs.map((r) => r.t);

test('mergeLogBatch: batch lines go before the first held line newer than them, in seq order', () => {
  const held = [{ t: 'artifact', seq: 5 }, { t: 'exec', seq: 9 }];
  const batch = [{ t: 'l1', seq: 1 }, { t: 'l6', seq: 6 }, { t: 'l7', seq: 7 }, { t: 'l12', seq: 12 }];
  assert.deepEqual(ids(mergeLogBatch(held, batch, 100)), ['l1', 'artifact', 'l6', 'l7', 'exec', 'l12']);
});

test('mergeLogBatch: a held line without a seq stays where it is; nothing held keeps the batch as is', () => {
  const held = [{ t: 'a', seq: 2 }, { t: 'ui-error' }, { t: 'b', seq: 8 }];
  const batch = [{ t: 'l3', seq: 3 }, { t: 'l9', seq: 9 }];
  assert.deepEqual(ids(mergeLogBatch(held, batch, 100)), ['a', 'ui-error', 'l3', 'b', 'l9']);
  assert.deepEqual(ids(mergeLogBatch([], batch, 100)), ['l3', 'l9']);
});

test('mergeLogBatch: the same frame held and batched is kept once; only the newest max lines stay', () => {
  const held = [{ t: 'held4', seq: 4 }];
  const batch = [{ t: 'l3', seq: 3 }, { t: 'dup4', seq: 4 }, { t: 'l5', seq: 5 }];
  assert.deepEqual(ids(mergeLogBatch(held, batch, 100)), ['l3', 'held4', 'l5']);
  assert.deepEqual(ids(mergeLogBatch(held, batch, 2)), ['held4', 'l5']);
});
