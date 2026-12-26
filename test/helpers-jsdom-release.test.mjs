import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';

mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
let release;
const trackDom = useDomRelease((fn) => { release = fn; });
const openWindow = () => trackDom(new JSDOM('<p>text</p>'));

test('an interval started while a window was open stops when the window is released', () => {
  openWindow();
  let ticks = 0;
  setInterval(() => { ticks++; }, 10);
  mock.timers.tick(20);
  assert.equal(ticks, 2);
  release();
  mock.timers.tick(20);
  assert.equal(ticks, 2);
});

test('a timeout of a released window does nothing while the next window is open, and still runs when none is', () => {
  const painted = [];
  openWindow();
  setTimeout(() => painted.push('first'), 10);
  release();
  openWindow();
  mock.timers.tick(10);
  assert.deepEqual(painted, []);
  setTimeout(() => painted.push('second'), 10);
  release();
  mock.timers.tick(10);
  assert.deepEqual(painted, ['second']);
});

test('a timeout that throws or rejects after its window was released fails no test', async () => {
  let ran = 0;
  openWindow();
  setTimeout(() => { ran++; throw new Error('thrown after the window was released'); }, 10);
  setTimeout(async () => { ran++; throw new Error('rejected after the window was released'); }, 10);
  release();
  mock.timers.tick(10);
  await nextTurn();
  assert.equal(ran, 2);
});
