import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml } from '../src/shared/html.mjs';

test('escapes & < > " and \', once each', () => {
  assert.equal(escapeHtml(`& < > " '`), '&amp; &lt; &gt; &quot; &#39;');
  assert.equal(escapeHtml('&amp;'), '&amp;amp;');
  assert.equal(escapeHtml('<a title=\'x\'>'), '&lt;a title=&#39;x&#39;&gt;');
});

