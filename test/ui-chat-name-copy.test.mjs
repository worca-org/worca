import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { INDEX_HTML, readIndexHtml } from '../src/core/read-index-html.mjs';
import { SERVER_MJS, readServerSource } from '../src/core/read-server-source.mjs';

const read = (p) => (p === INDEX_HTML ? readIndexHtml() : p === SERVER_MJS ? readServerSource()
  : readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const walk = (dir) => readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.(m?js)$/.test(e.name) ? [`${dir}/${e.name}`] : []);

test('the Settings tab and the assistant\'s prompt say Chat', () => {
  const doc = new JSDOM(readIndexHtml()).window.document;
  assert.equal(doc.querySelector('[data-tab="ask"]').textContent.trim(), 'Chat');
  assert.ok(read('src/core/ask/prompt.mjs').includes("'You are worca\\'s Chat assistant, built into worca-cc ("));
  assert.ok(read('extension/src/background.mjs').includes("title: 'Worca Chat: ask about selection'"));
});

test('no user-visible "Ask Worca", "Ask Chat" or "Ask on <engine>" is left in the UI, the server, src or the extension (comments aside)', () => {
  const files = [INDEX_HTML, SERVER_MJS, ...walk('ui/public'), ...walk('src'), ...walk('extension/src')];
  assert.ok(files.length > 100, `${files.length} files`);
  const bare = (f, src) => {
    const out = src.replace(/(^|[\s;,(){}[\]])\/\*[\s\S]*?\*\//g, '$1').replace(/<!--[\s\S]*?-->/g, '')
      .replace(/(^\s*|[;,(){}[\]]\s+)\/\/.*$/gm, '$1');
    return f === 'src/core/db.mjs' ? out.replace(/\s--\s.*$/gm, '') : out;
  };
  const banned = [/.{0,40}\bAsk Worca\b.{0,20}/g, /.{0,40}\bAsk Chat\b.{0,20}/g, /.{0,40}\bAsk on (?:[A-Z]|\$\{).{0,20}/g];
  const left = files.flatMap((f) => { const src = bare(f, read(f)); return banned.flatMap((re) => [...src.matchAll(re)]
    .map((m) => `${f}: ${m[0].trim()}`)); });
  assert.deepEqual(left, []);
});
