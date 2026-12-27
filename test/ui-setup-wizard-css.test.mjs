import { test } from 'node:test';
import assert from 'node:assert/strict';
import { styleRules } from './helpers/css-rules.mjs';

const ruleOf = (sel) => styleRules().filter((r) => r.sel === sel).map((r) => r.body).join('');

test('the look row: code is mono, strong is ink, the body stays ink-2', () => {
  assert.match(ruleOf('.setup-card .sg-look-body code'), /font-family:\s*var\(--mono\)/);
  assert.match(ruleOf('.setup-card .sg-look-body strong'), /color:\s*var\(--ink\)/);
  assert.match(ruleOf('.setup-card .sg-look-body'), /color:\s*var\(--ink-2\)/);
});
