import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { zIndexOf } from './helpers/css-rules.mjs';

const css = readStyleCss()
  .replace(/\/\*[\s\S]*?\*\//g, '');
const html = readIndexHtml();

function maxZIndex(match) {
  let max = -Infinity;
  const re = /([^{}]+)\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    if (!match(m[1].trim())) continue;
    if (/z-index\s*:/.test(m[2])) max = Math.max(max, zIndexOf(m[2]));
  }
  return max;
}

test('folder browser stacks above the export modal (Browse… picker is usable)', () => {
  assert.match(html, /id="folder-browser"[^>]*class="[^"]*viewer-modal/);
  assert.match(html, /id="export-modal"[^>]*class="[^"]*viewer-modal/);
  assert.ok(html.indexOf('id="export-modal"') > html.indexOf('id="folder-browser"'),
    'export modal must come after the folder browser in the DOM (the reason for the collision)');

  const folderZ = maxZIndex((sel) => sel.includes('#folder-browser'));
  const exportZ = maxZIndex((sel) => sel === '.viewer-modal' || sel.includes('#export-modal'));
  assert.ok(Number.isFinite(exportZ), 'the export modal has a z-index to compare with');
  assert.ok(folderZ > exportZ,
    `folder browser (z-index ${folderZ}) must stack above the export modal (z-index ${exportZ})`);
});
