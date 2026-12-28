import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtUsd } from '../src/shared/format.mjs';

const table = (fn, rows) => { for (const [input, want] of rows) assert.equal(fn(input), want, `${String(input)}`); };

test('a cost: grouped dollars, real spend under a cent never reads as free, nothing for no number', () => {
  table(fmtUsd, [[null, '$0.00'], [undefined, ''], [NaN, ''], ['x', ''], [-1, '$-1.00'], [0, '$0.00'], [0.004, '<$0.01'],
    [0.01, '$0.01'], [12345.6, '$12,345.60'], ['3.5', '$3.50']]);
  assert.equal(fmtUsd(undefined, { empty: '$0.00' }), '$0.00');
  assert.equal(fmtUsd(NaN, { empty: null }), null);
});
