import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pendingSaves } from '../ui/public/pending-saves.mjs';
import { held } from './helpers/fake-host.mjs';

const settle = () => new Promise((r) => { setImmediate(r); });

test('a read waits for all saves of its item, in whatever order they end, also refused ones; another item is read at once', async () => {
  const saves = pendingSaves();
  const [first, endFirst] = held('first');
  const [second, endSecond] = held(() => { throw new Error('no answer'); });
  const read = [];
  const one = saves.save('a', first);
  const two = assert.rejects(saves.save('a', second), /no answer/);
  const reading = saves.read('a', async () => { read.push('a'); });
  await saves.read('b', async () => { read.push('b'); });
  endSecond();
  await two;
  await settle();
  assert.deepEqual([read, saves.has('a')], [['b'], true]);
  endFirst();
  assert.equal(await one, 'first');
  await reading;
  assert.deepEqual([read, saves.has('a')], [['b', 'a'], false]);
});

test('a save inside a save of the same item ends, and the read comes after both', async () => {
  const saves = pendingSaves();
  const order = [];
  const outer = saves.save('a', async () => { await saves.save('a', async () => { order.push('inner'); }); await settle(); order.push('outer'); });
  await saves.read('a', async () => { order.push('read'); });
  await outer;
  assert.deepEqual(order, ['inner', 'outer', 'read']);
});

test('a read waits also for a save of its item that starts while it waits', async () => {
  const saves = pendingSaves();
  const [first, endFirst] = held();
  const [second, endSecond] = held();
  let read = false;
  saves.save('a', first);
  const reading = saves.read('a', async () => { read = true; });
  saves.save('a', second);
  endFirst();
  await settle();
  assert.equal(read, false, 'the second save is still out');
  endSecond();
  await reading;
  assert.equal(read, true);
});
