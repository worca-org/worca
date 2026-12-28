import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractResultCost } from '../src/core/claude-runner.mjs';

test('the cost of a claude turn is read as that number: a zero is a zero, no number is no number', () => {
  const costs = [{ total_cost_usd: 0.1234 }, { cost_usd: 0.5 }, { total_cost_usd: 0 }, {}, { total_cost_usd: 'NaN' }, { total_cost_usd: -5 }];
  assert.deepEqual(costs.map((cost) => extractResultCost({ type: 'result', ...cost })), [0.1234, 0.5, 0, null, null, null]);
  assert.equal(extractResultCost({ type: 'assistant', message: {} }), null);
  assert.equal(extractResultCost(null), null);
});
