import { test } from 'node:test';
import assert from 'node:assert/strict';
import { styleRules } from './helpers/css-rules.mjs';

const RULES = styleRules();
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

test('a command that waits for approval is never clamped, clipped or kept on one line', () => {
  const rules = RULES.filter((x) => /\.ask-acard-cmd(?![-\w])/.test(x.sel));
  assert.ok(rules.length >= 2);
  for (const { sel, body: b } of rules) assert.doesNotMatch(b, /line-clamp|(?:^|[;\s])(?:max-height|height|overflow(?:-[xy])?|text-overflow|clip-path)\s*:|white-space:\s*(?:nowrap|pre)\s*(?:;|$)/, sel);
  assert.match(body('.ask-acard-cmd'), /(?:^|;)overflow-wrap:anywhere;/);
});
