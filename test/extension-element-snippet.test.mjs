import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { htmlSnippet } from '../src/shared/element-snippet.mjs';

const dom = (body) => new JSDOM(`<!doctype html><html><body>${body}</body></html>`).window.document;

test('htmlSnippet drops the value of EVERY input (hidden CSRF tokens, text fields), not only passwords', () => {
  const doc = dom('<form id="f"><input type="hidden" name="csrf" value="tok-123"><input name="q" value="secret query"><input type="password" value="hunter2"><input type="submit" value="Go"></form>');
  const s = htmlSnippet(doc.getElementById('f'));
  for (const v of ['tok-123', 'secret query', 'hunter2', 'value=']) assert.ok(!s.includes(v), v);
  assert.match(s, /name="csrf"/, 'the rest of the input stays');
  assert.equal(doc.querySelector('[name=csrf]').getAttribute('value'), 'tok-123', 'the page is untouched');
});

