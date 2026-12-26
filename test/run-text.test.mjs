import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clip, clipMiddle } from '../src/core/run-text.mjs';

test('a shortened text shows no part of a token that the cut goes through', () => {
  const token = ['ghp', 'A1b2C3d4E5'.repeat(4)].join('_');
  const around = (x, y) => `${'x'.repeat(x)} ${token} ${'y'.repeat(y)}`;
  for (const [name, cut] of [
    ['clip', clip(around(30, 120), 50)],
    ['clipMiddle, the end of its head', clipMiddle(around(30, 120), 150)],
    ['clipMiddle, the start of its tail', clipMiddle(around(200, 30), 100)],
  ]) {
    assert.match(cut, /^x{30}.*…/, name);
    assert.doesNotMatch(cut, /A1b2|C3d4|E5/, name);
  }
});
