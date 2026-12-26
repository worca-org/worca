import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { abortError, isAbort, mapLimit, sleep } from '../src/core/async-util.mjs';

test('abortError: an Error named AbortError with the message asked for, and a code only when one is given', () => {
  const plain = abortError();
  assert.ok(plain instanceof Error);
  assert.deepEqual([plain.name, plain.message, 'code' in plain], ['AbortError', 'aborted', false]);
  const coded = abortError('The copy was stopped', { code: 'ABORT_ERR' });
  assert.deepEqual([coded.name, coded.message, coded.code], ['AbortError', 'The copy was stopped', 'ABORT_ERR']);
});

test('isAbort goes by the name alone, whoever made the error', () => {
  for (const [err, is] of [
    [abortError(), true], [new DOMException('x', 'AbortError'), true], [AbortSignal.abort().reason, true], [{ name: 'AbortError' }, true],
    [new DOMException('x', 'TimeoutError'), false], [new Error('the operation was aborted'), false], [{ code: 'ABORT_ERR' }, false],
    [null, false], [undefined, false], ['AbortError', false],
  ]) assert.equal(isAbort(err), is, String(err?.name ?? err));
});

test('sleep: waits its time, never rejects, and an abort ends it early', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stop = new AbortController();
  const ended = [];
  const waits = Promise.all([sleep(100).then(() => ended.push('timer')), sleep(100_000, stop.signal).then(() => ended.push('abort'))]);
  await Promise.resolve();
  t.mock.timers.tick(99);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ended, []);
  t.mock.timers.tick(1);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ended, ['timer']);
  stop.abort(new Error('stop'));
  await waits;
  assert.deepEqual(ended, ['timer', 'abort']);
  for (const [ms, signal] of [[0], [-1], [undefined], [null], [100_000, stop.signal]]) assert.equal(await sleep(ms, signal), undefined, String(ms));
});

test('a command that only waits in sleep still ends its work', () => {
  const url = new URL('../src/core/async-util.mjs', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { sleep } from ${JSON.stringify(url)}; await sleep(5); console.log('worked');`], { encoding: 'utf8' });
  assert.deepEqual([r.stdout.trim(), r.status], ['worked', 0]);
});

test('sleep leaves no listener on the signal it was given', async () => {
  const signal = new EventTarget();
  let listening = 0;
  const [add, remove] = [signal.addEventListener.bind(signal), signal.removeEventListener.bind(signal)];
  signal.addEventListener = (...a) => { listening += 1; add(...a); };
  signal.removeEventListener = (...a) => { listening -= 1; remove(...a); };
  await sleep(1, signal);
  assert.equal(listening, 0);
});

test('mapLimit: answers in the order of the items, never more than the limit at once, item and index handed over', async () => {
  let live = 0; let peak = 0;
  const seen = [];
  const out = await mapLimit([5, 1, 3, 2], 2, async (x, i) => {
    seen.push([x, i]);
    live += 1; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, x));
    live -= 1;
    return x * 10;
  });
  assert.deepEqual(out, [50, 10, 30, 20]);
  assert.equal(peak, 2);
  assert.deepEqual(seen, [[5, 0], [1, 1], [3, 2], [2, 3]]);
});

test('mapLimit: no items is no work, a limit past the items or below one still does all of it, a failure reaches the caller', async () => {
  assert.deepEqual(await mapLimit([], 4, async () => { throw new Error('never called'); }), []);
  for (const limit of [9, 1, 0, -1, NaN, undefined]) assert.deepEqual(await mapLimit([1, 2, 3], limit, (x) => x + 1), [2, 3, 4], String(limit));
  await assert.rejects(mapLimit([1, 2, 3], 2, async (x) => { if (x === 2) throw new Error('two failed'); return x; }), /two failed/);
});
