import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { INDEX_HTML, readIndexHtml } from '../src/core/read-index-html.mjs';

const read = (p) => (p === INDEX_HTML ? readIndexHtml() : readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

test('no user-visible "Settings › Models" / "Settings › Providers" and no #settings/models link is left (comments aside)', () => {
  const files = [
    INDEX_HTML,
    ...['ui/public', 'src/shared'].flatMap((dir) => readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true }).filter((f) => /\.(m?js)$/.test(f)).map((f) => `${dir}/${f}`)),
    ...['src/core/ask', 'src/core/design/chat'].flatMap((dir) => readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((f) => f.endsWith('.mjs')).map((f) => `${dir}/${f}`)),
  ];
  assert.ok(files.length > 40, `${files.length} files`);
  const bare = (src) => src.replace(/(^|[\s;,(){}[\]])\/\*[\s\S]*?\*\//g, '$1').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^\s*|[;,(){}[\]]\s+)\/\/.*$/gm, '$1');
  const left = files.flatMap((f) => [...bare(read(f)).matchAll(/.{0,40}(?:Settings › (?:Models|Providers)\b|#settings\/(?:models|providers)\b).{0,20}/g)]
    .map((m) => `${f}: ${m[0].trim()}`));
  assert.deepEqual(left, []);
});
