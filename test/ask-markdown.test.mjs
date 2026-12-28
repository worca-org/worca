import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { createMarkdownRenderer } from '../ui/public/ask-markdown.mjs';

let dom;
before(() => { dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost:4317/' }); });

const realLoad = async () => ({
  marked: (await import('marked')).marked,
  createDOMPurify: (await import('dompurify')).default,
});

async function makeReady({ hljsLoader = { forLanguage: async () => null }, load = realLoad } = {}) {
  const r = createMarkdownRenderer({ doc: dom.window.document, load, hljsLoader });
  assert.equal(await r.ensure(), true);
  return r;
}

function htmlOf(result) {
  assert.equal(result.kind, 'md');
  const div = dom.window.document.createElement('div');
  div.appendChild(result.frag);
  return div;
}

test('ask-markdown: every hostile sample is neutralised', async () => {
  const r = await makeReady();
  const hostile = [
    '<script>window.__pwned = 1</script>',
    '<img src=x onerror="window.__pwned=2">',
    '[x](javascript:alert(1))',
    '[y](data:text/html,<script>1</script>)',
    '<iframe src="https://evil"></iframe>',
    '<form action="/api/run"><input name="ok"></form>',
    '<a id="confirm-ok" name="runs">clobber</a>',
    '<style>body{display:none}</style>',
    '<b onclick="1">b</b>',
    '<svg onload="window.__pwned=3"><circle r="1"/></svg>',
  ].join('\n\n');
  const out = htmlOf(r.render(hostile));
  assert.equal(out.querySelector('script,iframe,form,style,svg,img'), null);
  assert.equal(out.querySelector('[onerror],[onclick],[onload],[id],[name],[action],[src]'), null);
  for (const a of out.querySelectorAll('a[href]')) {
    assert.match(a.getAttribute('href'), /^(?:https?:|mailto:|#)/i);
  }
  assert.equal(dom.window.__pwned, undefined);
});

test('ask-markdown: code stays plain when the highlighter lets one foreign tag, attribute or class through', async () => {
  let html = '';
  const r = await makeReady({ hljsLoader: { forLanguage: async (lang) => ({ lang, highlight: () => html }) } });
  for (html of ['<b>const</b> a = 1;\n', '<span class="hljs-keyword" onclick="alert(1)">const</span> a = 1;\n', '<span class="btn">const</span> a = 1;\n']) {
    const host = dom.window.document.createElement('div');
    host.appendChild(r.render('```js\nconst a = 1;\n```').frag);
    await r.highlight(host);
    assert.equal(host.querySelector('code').innerHTML, 'const a = 1;\n', html);
  }
});

