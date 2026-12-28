import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyedQueue } from '../src/core/keyed-queue.mjs';

const tick = () => new Promise((r) => setImmediate(r));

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

