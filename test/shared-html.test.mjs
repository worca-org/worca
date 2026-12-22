// One escaper for text that goes into markup: the five characters, and nothing at all for no value. The rows below the
// first are the surfaces that used to leave the apostrophe alone, or that printed the word "null".
import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml } from '../src/shared/html.mjs';
import { flagRowsHtml } from '../ui/public/flags-view.mjs';
import { howtoButtonHtml } from '../ui/public/how-it-works/howto-button.mjs';
import { parseC4, renderToSVG } from '../ui/public/c4/c4-view.mjs';
import { tocHtml } from '../src/core/design/doc-kind.mjs';

test('escapes & < > " and \', once each', () => {
  assert.equal(escapeHtml(`& < > " '`), '&amp; &lt; &gt; &quot; &#39;');
  assert.equal(escapeHtml('&amp;'), '&amp;amp;');
  assert.equal(escapeHtml('<a title=\'x\'>'), '&lt;a title=&#39;x&#39;&gt;');
});

test('nothing for no value; any other value as its text', () => {
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(''), '');
  assert.equal(escapeHtml(0), '0');
  assert.equal(escapeHtml(false), 'false');
});

test('a Labs row escapes an apostrophe, and a flag without a description shows none', () => {
  const html = flagRowsHtml([{ key: 'k', title: "Bob's <flag>", description: null, stage: 'beta', on: false, locked: false }]);
  assert.match(html, /aria-label="Bob&#39;s &lt;flag&gt;"/);
  assert.match(html, /<p class="flag-row-desc"><\/p>/);
});

test('the How it works button escapes an apostrophe in its page name', () => {
  assert.match(howtoButtonHtml({ area: 'runs', label: "How Bob's page works" }), /aria-label="How Bob&#39;s page works"/);
});

test('a diagram escapes an apostrophe in a title', () => {
  const m = parseC4(`specification { element system }
model { a = system "Bob's system" }
views { view index { include * } }`);
  const { svg } = renderToSVG(m, 'index');
  assert.match(svg, /Bob&#39;s/);
  assert.doesNotMatch(svg, /Bob's/);
});

test("a document's contents list escapes its headings", () => {
  assert.match(tocHtml({ sections: [{ id: 'a', html: '<h2>Bob\'s "A &amp; B"</h2>' }] }), /<span>Bob&#39;s &quot;A &amp; B&quot;<\/span>/);
});
