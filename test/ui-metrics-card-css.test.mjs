// test/ui-metrics-card-css.test.mjs — a long unbroken value (the web access card's URL) wraps inside the card:
// the value may shrink to the row and its text breaks anywhere; it is never cut, decoded or given an ellipsis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { styleRules } from './helpers/css-rules.mjs';

const RULES = styleRules();
/** The one rule every page gives the selector, whatever part it lives in. */
const body = (sel) => {
  const found = RULES.filter((x) => x.sel === sel && x.media === '');
  assert.equal(found.length, 1, sel);
  return found[0].body;
};

test('the change value can shrink to the row', () => {
  const b = body('.ask-mcard-change-val');
  assert.match(b, /(?:^|;)min-width:0;/);
  assert.match(b, /(?:^|;)max-width:100%;/);
});

test('the after text breaks anywhere and is never truncated', () => {
  const b = body('.ask-mcard-after');
  assert.match(b, /(?:^|;)overflow-wrap:anywhere;/);
  assert.match(b, /(?:^|;)min-width:0;/);
  assert.doesNotMatch(b, /text-overflow|white-space:nowrap|overflow:hidden/);
});

test('the summary text (the host) breaks anywhere and can shrink', () => {
  const b = body('.ask-mcard-summary>span');
  assert.match(b, /(?:^|;)overflow-wrap:anywhere;/);
  assert.match(b, /(?:^|;)min-width:0;/);
});

test('the declined stub breaks a long host anywhere', () => {
  assert.match(body('.ask-card-stub'), /(?:^|;)overflow-wrap:anywhere;/);
});
