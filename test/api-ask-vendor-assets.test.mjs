// test/api-ask-vendor-assets.test.mjs
// Ask Worca §10.7: the two ESM vendor routes for the chat's markdown pipeline.
// marked has NO default export (use mod.marked); dompurify default-exports a
// factory. Both files are self-contained ESM, so the data:-URL import proves
// the served bytes are the real module. Misses fall into the existing /vendor
// no-store 404; nothing here may disturb the hljs routes or the SPA fallback.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { appServer } from './helpers/app-server.mjs';

import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

let srv;
let base;

before(async () => {
  const mod = await import('../ui/server.mjs');
  srv = appServer(mod.app);
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      srv.off('error', reject);
      resolve();
    });
  });
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) {
    await new Promise((resolve) => {
      srv.close(resolve);
      srv.closeAllConnections();
    });
  }
});

test('both vendor modules are served as importable ESM with the promised shapes', async () => {
  const cases = [
    { path: '/vendor/marked/marked.esm.js', expectMarked: true },
    { path: '/vendor/marked/marked.esm.js?retry=1', expectMarked: true },
    { path: '/vendor/dompurify/purify.es.mjs', expectMarked: false },
  ];
  for (const { path: pathname, expectMarked } of cases) {
    const res = await fetch(`${base}${pathname}`);
    assert.equal(res.status, 200, pathname);
    assert.match(res.headers.get('content-type') || '', /javascript/i, pathname);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', pathname);
    const source = await res.text();
    const mod = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    if (expectMarked) {
      assert.equal(typeof mod.marked, 'function', `${pathname} exposes mod.marked`);
      assert.equal(mod.default, undefined, `${pathname} has no default export`);
      assert.equal(mod.marked.parse('**b**', { gfm: true, breaks: true, async: false }), '<p><strong>b</strong></p>\n');
    } else {
      assert.equal(typeof mod.default, 'function', `${pathname} default-exports the DOMPurify factory`);
    }
  }
});

test('vendor misses stay plain no-store 404s and never the SPA shell', async () => {
  const paths = [
    '/vendor/marked/',
    '/vendor/marked/marked.cjs',
    '/vendor/marked/package.json',
    '/vendor/dompurify/purify.cjs.js',
    '/vendor/dompurify/%2e%2e%2fpackage.json',
    '/vendor/marked/marked.esm.js.map',
  ];
  for (const pathname of paths) {
    const res = await fetch(`${base}${pathname}`);
    assert.equal(res.status, 404, pathname);
    assert.doesNotMatch(res.headers.get('content-type') || '', /text\/html/i, pathname);
    assert.match(res.headers.get('cache-control') || '', /no-store/i, pathname);
    assert.doesNotMatch(await res.text(), /<!doctype html/i, pathname);
  }
});

test('T-V1 the Office preview fallback\'s two UMD scripts are served (JS, nosniff) and, evaluated in that order, set JSZip and docx', async () => {
  const { JSDOM } = await import('jsdom');
  const { window: win } = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'http://localhost:4317/' });
  for (const pathname of ['/vendor/jszip/jszip.min.js', '/vendor/docx-preview/docx-preview.min.js']) {
    const res = await fetch(`${base}${pathname}`);
    assert.equal(res.status, 200, pathname);
    assert.match(res.headers.get('content-type') || '', /^text\/javascript/i, pathname);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', pathname);
    win.eval(await res.text());     // UMD, never a data: ESM import (it has no exports)
  }
  assert.equal(typeof win.JSZip.loadAsync, 'function');
  assert.equal(typeof win.docx.renderAsync, 'function');
  assert.equal(typeof win.docx.parseAsync, 'function');
});

test('T-V2 no other jszip / docx-preview path is served: plain no-store 404s, never the SPA shell', async () => {
  for (const pathname of ['/vendor/docx-preview/docx-preview.mjs', '/vendor/jszip/jszip.js', '/vendor/jszip/../package.json',
    '/vendor/jszip/%2e%2e%2fpackage.json', '/vendor/docx-preview/docx-preview.min.js.map', '/vendor/jszip/']) {
    const res = await fetch(`${base}${pathname}`);
    assert.equal(res.status, 404, pathname);
    assert.doesNotMatch(res.headers.get('content-type') || '', /text\/html/i, pathname);
    assert.match(res.headers.get('cache-control') || '', /no-store/i, pathname);
    assert.doesNotMatch(await res.text(), /<!doctype html/i, pathname);
  }
});

test('every vendor file goes out with its own type, cache and policy, and a name off the allow list is a miss', async () => {
  const JS = 'text/javascript; charset=utf-8';
  const DAY = 'public, max-age=86400';
  const none = 'public, max-age=0';       // no Cache-Control of our own: the static sender's default
  const served = [
    ['/vendor/hljs/core.min.js', JS, none], ['/vendor/hljs/languages/javascript.min.js', JS, none],
    ['/vendor/marked/marked.esm.js', JS, none], ['/vendor/dompurify/purify.es.mjs', JS, none],
    ['/vendor/jszip/jszip.min.js', JS, none], ['/vendor/docx-preview/docx-preview.min.js', JS, none],
    ['/vendor/ort/ort-wasm-simd-threaded.mjs', JS, DAY], ['/vendor/ort/ort-wasm-simd-threaded.wasm', 'application/wasm', DAY],
    ['/vendor/vad/bundle.min.js', JS, DAY], ['/vendor/vad/silero_vad_v5.onnx', 'application/octet-stream', DAY],
    ['/vendor/xterm/xterm.mjs', JS, DAY], ['/vendor/xterm/xterm.css', 'text/css; charset=utf-8', DAY], ['/vendor/xterm/addon-fit.mjs', JS, DAY],
    ['/vendor/brand-icons/codex-color.svg', 'image/svg+xml', DAY, 'sandbox'],
  ];
  for (const [path, type, cache, csp = null] of served) {
    const res = await fetch(`${base}${path}`, { method: 'HEAD' });
    assert.deepEqual([res.status, res.headers.get('content-type'), res.headers.get('cache-control'), res.headers.get('x-content-type-options'), res.headers.get('content-security-policy')],
      [200, type, cache, 'nosniff', csp], path);
  }
  for (const path of ['/vendor/hljs/languages/no-such.min.js', '/vendor/hljs/languages/core.js', '/vendor/hljs/languages/..%2Fcore.min.js',
    '/vendor/brand-icons/no-such.svg', '/vendor/brand-icons/Codex-Color.svg', '/vendor/brand-icons/..%2Fpackage.json', '/vendor/xterm/xterm.js', '/vendor/vad/index.js']) {
    const res = await fetch(`${base}${path}`);
    assert.deepEqual([res.status, res.headers.get('cache-control')], [404, 'no-store'], path);
  }
});

test('a checked vendor file that is gone when the server starts gets a warning and no route, and the others keep theirs', async (t) => {
  const { vendorFiles } = await import('../ui/server/vendor-files.mjs');
  const all = vendorFiles();
  const gone = all.filter((row) => /xterm\.(mjs|css)$/.test(row.path));
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', (file) => !gone.some((row) => row.file === file) && exists(file));
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(vendorFiles().map((row) => row.path), all.filter((row) => !gone.includes(row)).map((row) => row.path));
  assert.deepEqual(warn.mock.calls.map((c) => c.arguments[0]), gone.map((row) => `[worca-ui] terminal asset missing: ${row.file}`));
  assert.equal(gone.length, 2);
});
