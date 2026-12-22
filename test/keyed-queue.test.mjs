// test/keyed-queue.test.mjs — the one in-process queue (src/core/keyed-queue.mjs): calls with one key run one after the
// other, calls with different keys side by side, and a call that fails holds nobody up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyedQueue } from '../src/core/keyed-queue.mjs';

const tick = () => new Promise((r) => setImmediate(r));
/** A promise that is settled by hand. */
function held() {
  let release; let fail;
  const promise = new Promise((res, rej) => { release = res; fail = rej; });
  return { promise, release, fail };
}

test('calls with one key run in the order they came, never two at once', async () => {
  const queue = createKeyedQueue();
  const seen = [];
  const job = (name, ticks) => async () => {
    seen.push(`${name} starts`);
    for (let i = 0; i < ticks; i += 1) await tick();
    seen.push(`${name} ends`);
    return name;
  };
  const all = await Promise.all([queue.run('k', job('a', 3)), queue.run('k', job('b', 0)), queue.run('k', job('c', 1))]);
  assert.deepEqual(all, ['a', 'b', 'c'], 'each caller gets its own answer');
  assert.deepEqual(seen, ['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
});

test('a call that comes when the first is over and the second still runs waits for the second', async () => {
  const queue = createKeyedQueue();
  const slow = held();
  const first = queue.run('k', () => {});
  const second = queue.run('k', () => slow.promise);
  await first;
  await tick();
  let started = false;
  const third = queue.run('k', () => { started = true; });
  await tick();
  assert.equal(started, false);
  slow.release();
  await Promise.all([second, third]);
  assert.equal(started, true);
});

test('another key does not wait', async () => {
  const queue = createKeyedQueue();
  const slow = held();
  const first = queue.run('a', () => slow.promise);
  assert.equal(await queue.run('b', () => 'side by side'), 'side by side');
  slow.release('a');
  assert.equal(await first, 'a');
});

test('two queues never wait for each other, whatever the key', async () => {
  const slow = held();
  const first = createKeyedQueue().run('k', () => slow.promise);
  assert.equal(await createKeyedQueue().run('k', () => 'free'), 'free');
  slow.release();
  await first;
});

test('a call never starts inside run(), idle queue or not, and gets no argument', async () => {
  const queue = createKeyedQueue();
  for (const round of [1, 2]) {
    let args = null;
    const done = queue.run('k', (...a) => { args = a; return 'value the next call must not see'; });
    assert.equal(args, null, `round ${round}`);
    await done;
    assert.deepEqual(args, [], `round ${round}`);
  }
});

test('a failure reaches its own caller, thrown or rejected, and the next call runs all the same', async () => {
  const queue = createKeyedQueue();
  const bad = [queue.run('k', () => { throw new Error('thrown'); }), queue.run('k', async () => { throw new Error('rejected'); })];
  const next = queue.run('k', () => 'ran');
  assert.deepEqual((await Promise.allSettled(bad)).map((r) => r.reason?.message), ['thrown', 'rejected']);
  assert.equal(await next, 'ran');
});

test('an idle key is forgotten, after a failure too; a waiting one is not', async (t) => {
  // The queue keeps its entries in a Map: the one that is handed this test's key is watched.
  const key = { toString: () => 'watched' };
  let entries = null;
  const set = Map.prototype.set;
  t.mock.method(Map.prototype, 'set', function watched(k, v) { if (k === key) entries = this; return set.call(this, k, v); });
  const queue = createKeyedQueue();
  const slow = held();
  const first = queue.run(key, () => slow.promise);
  const second = queue.run(key, () => { throw new Error('no'); });
  slow.release();
  await first;
  assert.equal(entries.size, 1, 'the second call still has its turn to take');
  await assert.rejects(second, /no/);
  await tick();
  assert.equal(entries.size, 0);
  assert.equal(await queue.run(key, () => 'again'), 'again');
});
