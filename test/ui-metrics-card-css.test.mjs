// test/ui-metrics-card-css.test.mjs — a long unbroken value (the web access card's URL) wraps inside the card:
// the value may shrink to the row and its text breaks anywhere; it is never cut, decoded or given an ellipsis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cssRules } from './helpers/css-rules.mjs';

const RULES = cssRules(readFileSync('ui/public/chat/metrics-card.css', 'utf8'));
const body = (sel) => {
  const r = RULES.find((x) => x.sel === sel && x.media === '');
  assert.ok(r, sel);
  return r.body;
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
  const live = cssRules(readFileSync('ui/public/chat/ask-worca-live.css', 'utf8'));
  const r = live.find((x) => x.sel === '.ask-card-stub' && x.media === '');
  assert.ok(r);
  assert.match(r.body, /(?:^|;)overflow-wrap:anywhere;/);
});
