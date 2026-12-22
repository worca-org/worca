// test/wait-helper.test.mjs — the suite's shared waits (test/helpers/wait.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle, waitFor } from './helpers/wait.mjs';

test('waitFor resolves with the first truthy value and asks no more after it', async () => {
  const answers = [undefined, 0, '', { id: 'a' }, { id: 'b' }];
  let asked = 0;
  assert.deepEqual(await waitFor(() => answers[asked++], { step: 1 }), { id: 'a' });
  await settle(null, 5);
  assert.equal(asked, 4);
});

test('waitFor awaits a predicate that returns a promise, and lets its error through at once', async () => {
  let asked = 0;
  // A promise is truthy whatever it holds: a waitFor that did not await it would stop at the first one.
  assert.equal(await waitFor(async () => { asked += 1; return asked === 3 && 'third'; }, { step: 1 }), 'third');
  await assert.rejects(waitFor(async () => { throw new Error('no such run'); }), /^Error: no such run$/);
});

test('waitFor rejects after its time limit and names what it waited for', async () => {
  const box = { ready: false };
  const started = performance.now();
  await assert.rejects(waitFor(() => box.ready, { timeout: 20, step: 5 }), (err) => {
    assert.match(err.message, /20 ms/);
    assert.match(err.message, /\(\) => box\.ready/, 'the condition is in the message');
    return true;
  });
  assert.ok(performance.now() - started < 5_000, 'its own limit, not the 10 s one');
});

test('settle waits exactly n macrotasks', async () => {
  for (const n of [1, 3]) {
    let ran = 0; let timer = null;
    const count = () => { ran += 1; timer = setTimeout(count, 0); };
    timer = setTimeout(count, 0);
    await settle(null, n);
    clearTimeout(timer);
    assert.equal(ran, n);
  }
});
