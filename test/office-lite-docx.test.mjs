import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import createDOMPurify from 'dompurify';
import { docxPurifier, renderDocx } from '../ui/public/artifacts/office-docx.mjs';
import { openCappedZip } from '../ui/public/artifacts/office-zip.mjs';
import { OFFICE_LITE_LIMITS } from '../src/shared/artifact-kinds.mjs';
import { fixture } from './helpers/office-lite-fixtures.mjs';
import { officeVendor } from './helpers/office-vendor.mjs';

const L = OFFICE_LITE_LIMITS;
const NodeZip = (await import('node:module')).createRequire(import.meta.url)('jszip');

async function setup() {
  const { window: win } = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost:4317/' });
  const vendor = officeVendor(win);
  await vendor.importer('/vendor/jszip/jszip.min.js');
  await vendor.importer('/vendor/docx-preview/docx-preview.min.js');
  return { win, JSZip: win.JSZip, docx: win.docx };
}
async function render(name) {
  const s = await setup();
  const zip = await openCappedZip(s.JSZip, fixture(name), L);
  const out = await renderDocx({ zip, docx: s.docx, createDOMPurify, win: s.win, limits: L });
  return { ...s, ...out };
}
const styleText = (node) => [...node.querySelectorAll('style')].map((s) => s.textContent).join('\n');

test('a hostile Word file: no script, the script text stays text, no javascript: link, no handler, no outside picture', async () => {
  const { node } = await render('hostile.docx');
  assert.equal(node.querySelector('script'), null);
  assert.match(node.textContent, /<script>alert\(1\)<\/script>/);
  const a = [...node.querySelectorAll('a')].find((x) => x.textContent === 'click me');
  assert.ok(a, 'the link text is kept');
  assert.equal(a.hasAttribute('href'), false);
  for (const el of node.querySelectorAll('*')) {
    for (const at of el.attributes) assert.ok(!/^on/i.test(at.name), `${el.tagName} ${at.name}`);
  }
  for (const img of node.querySelectorAll('img')) assert.equal(img.hasAttribute('src'), false, 'not src="null", not remote');
  assert.ok(!/\}\s*body|body\s*\{/.test(styleText(node)), 'the style id injection is dropped');
  assert.ok(!node.innerHTML.includes('evil.example'));
});

test('a web page packed in a Word file draws no frame and no script, and the cleaner drops frames and styles', async () => {
  const { node, win } = await render('altchunk.docx');
  assert.equal(node.querySelector('iframe, script, img'), null);
  assert.match(node.textContent, /Before the chunk/);
  assert.ok(!node.textContent.includes('chunk text'));
  assert.equal(win.pwned, undefined);
  const p = docxPurifier(createDOMPurify, win);
  const d = win.document.createElement('div');
  d.append(p.sanitize('<iframe srcdoc="<script>parent.pwned=1</script>"></iframe><style>body{color:red}</style><p>ok</p>', new Set()));
  assert.equal(d.innerHTML, '<p>ok</p>');
});

