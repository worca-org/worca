import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngineReady } from '../ui/public/engine-ready.mjs';

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const engines = { engines: [{ name: 'claude', ready: true }], runEngine: 'claude', chatEngine: 'claude' };

function setup(t, answers) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10 * 60_000 });
  const keep = globalThis.fetch;
  const calls = { n: 0 };
  globalThis.fetch = async () => {
    const answer = typeof answers === 'function' ? answers(calls.n) : answers[Math.min(calls.n, answers.length - 1)];
    calls.n++;
    if (answer === 'fail') throw new Error('offline');
    return { ok: true, json: async () => answer };
  };
  t.after(() => { globalThis.fetch = keep; });
  return calls;
}

test('a waiter from a failed first load is called once the retry loads, and the rows are there', async (t) => {
  setup(t, ['fail', engines]);
  const ready = createEngineReady();
  let called = 0;
  ready.ready(() => { called++; });
  await settle();
  assert.equal(called, 0);
  t.mock.timers.tick(3000);
  await settle();
  assert.equal(called, 1);
  assert.equal(ready.current.length, 1);
});

test('after three failed retries no further request is made', async (t) => {
  const calls = setup(t, ['fail']);
  const ready = createEngineReady();
  ready.ready(() => {});
  await settle();
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(3000); await settle(); }
  assert.equal(calls.n, 4);
});

test('a failed load with nothing shown wakes nobody, so a waiter that registers again cannot loop', async (t) => {
  const calls = setup(t, ['fail']);
  const ready = createEngineReady();
  let called = 0;
  const waiter = () => { called++; ready.ready(waiter); };
  ready.ready(waiter);
  await settle();
  for (let i = 0; i < 5; i++) { t.mock.timers.tick(3000); await settle(); }
  assert.equal(called, 0);
  assert.equal(calls.n, 4);
});

test('a later success after the retries ran out still calls the kept waiter', async (t) => {
  const calls = setup(t, (n) => (n < 4 ? 'fail' : engines));
  const ready = createEngineReady();
  let called = 0;
  ready.ready(() => { called++; });
  await settle();
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(3000); await settle(); }
  assert.equal(called, 0);
  ready.ready();
  await settle();
  assert.equal(calls.n, 5);
  assert.equal(called, 1);
});

test('a failed reload after rows were shown wakes the waiter once, wipes the rows, then retries', async (t) => {
  const calls = setup(t, [engines, 'fail', engines]);
  const ready = createEngineReady();
  ready.ready();
  await settle();
  assert.equal(ready.current.length, 1);
  let called = 0;
  await ready.reload(() => { called++; });
  await settle();
  assert.equal(called, 1);
  assert.equal(ready.current, null);
  t.mock.timers.tick(3000);
  await settle();
  assert.equal(calls.n, 3);
  assert.equal(ready.current.length, 1);
});
