import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useAppTimers } from './helpers/app-timers.mjs';
import { settle, sleep, waitFor } from './helpers/wait.mjs';

test('waitFor resolves with the first truthy value and asks no more after it', async () => {
  const answers = [undefined, 0, '', { id: 'a' }, { id: 'b' }];
  let asked = 0;
  assert.deepEqual(await waitFor(() => answers[asked++], { step: 1 }), { id: 'a' });
  await settle(null, 5);
  assert.equal(asked, 4);
});

test('waitFor awaits a predicate that returns a promise, and lets its error through at once', async () => {
  let asked = 0;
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

test('settle also ends when its window is closed and runs no timers any more', { timeout: 2_000 }, async () => {
  await settle({ setTimeout() {} }, 1);
});

test('on the mock time of useAppTimers a real wait fails at once instead of hanging, and works again after it', async (t) => {
  useAppTimers(t);
  for (const wait of [() => sleep(1), () => settle(null, 1), () => waitFor(() => false)]) {
    const failed = Promise.resolve().then(wait).then(() => 'it waited', (err) => err.message);
    assert.match(await Promise.race([failed, new Promise((r) => setImmediate(r, 'it hangs'))]), /never end on mock time/);
  }
  t.mock.timers.reset();
  await sleep(1);
});
