import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { assembleDesign } from '../src/core/design/assemble.mjs';
import { EXPORT_FORMATS, printDesignPdf } from '../src/core/design/export.mjs';
import { createFilmExports } from '../src/core/design/film-mp4.mjs';
import { DESIGN_KINDS } from '../src/core/design/ids.mjs';
import { stageDesignKit } from '../src/core/design/kit.mjs';
import { designWorkDir } from '../src/core/design/paths.mjs';
import { createDesign, updateDesign } from '../src/core/design/store.mjs';
import { createThumbs } from '../src/core/design/thumb.mjs';
import { PDF_KINDS } from '../src/shared/design-names.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

useTempHome(after);
const HOSTILE = '<script>DESIGNJS()</script><iframe src="https://evil.invalid/"></iframe><object data="https://evil.invalid/"></object><base href="https://evil.invalid/">'
  + '<meta http-equiv="refresh" content="0;url=https://evil.invalid/"><link rel="preconnect" href="https://evil.invalid/">'
  + '<img src="https://evil.invalid/a.png"><img src="file:///etc/hosts"><p>Keep</p>';
const CANVAS = { web: { w: 1440 }, document: { w: 794 }, video: { w: 1920, h: 1080, fps: 60 } };

async function hostileDesign(kind) {
  const plan = { v: 1, kind, title: 'T', notes: '', canvas: CANVAS[kind] ?? { w: 1920, h: 1080 }, ...(kind === 'document' ? { page: 'A4', toc: true, numbered: false } : {}),
    sections: [{ id: 'hero', job: 'Hero', brief: 'b', parts: kind === 'document' ? ['html'] : ['html', 'js'], ...(kind === 'video' ? { duration: 1 } : { estHeight: 100 }) }] };
  const design = createDesign({ kind, title: 'T' }, { by: 'local' });
  const workDir = designWorkDir(design.id);
  const files = { 'plan.json': JSON.stringify(plan), 'sections/hero/script.js': 'DESIGNJS()',
    'shell.html': '<!doctype html><html><head><!--worca:head--></head><body><!--worca:sections--><!--worca:foot--></body></html>',
    'sections/hero/index.html': `<section data-section="hero" data-scene>${HOSTILE}</section>` };
  for (const [rel, text] of Object.entries(files)) { mkdirSync(dirname(join(workDir, rel)), { recursive: true }); writeFileSync(join(workDir, rel), text); }
  await stageDesignKit({ kind, workDir });
  assembleDesign({ workDir, plan, mode: 'dist' });
  return { design: updateDesign(design.id, { status: 'done' }), plan };
}

function standInChrome() {
  const dir = tmpDir('worca-stand-in-chrome-');
  const bin = join(dir, 'chrome.mjs');
  writeFileSync(bin, `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(name + '='))?.slice(name.length + 1);
const seen = { args, asked: [] };
const end = () => { writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify(seen)); process.exit(0); };
const out = flag('--screenshot') ?? flag('--print-to-pdf');
if (out) { seen.html = readFileSync(fileURLToPath(args.at(-1)), 'utf8'); writeFileSync(out, '<< /Type /Page >>'); end(); }
const { WebSocketServer } = await import(${JSON.stringify(import.meta.resolve('ws'))});
const server = new WebSocketServer({ port: 0, host: '127.0.0.1' }, () => writeFileSync(join(flag('--user-data-dir'), 'DevToolsActivePort'), server.address().port + '\\n/x'));
server.on('connection', (ws) => ws.on('message', (data) => {
  const { id, method, params } = JSON.parse(data);
  if (method === 'Browser.close') return end();
  ws.send(JSON.stringify({ id, result: { targetId: 't', sessionId: 's' } }));
  if (method.startsWith('Fetch.')) seen.asked.push([method, params.requestId ?? null]);
  if (method !== 'Page.navigate') return;
  seen.html = readFileSync(fileURLToPath(params.url.split('?')[0]), 'utf8');
  for (const [requestId, resourceType, frameId, url] of [['own page', 'Document', 'top', params.url], ['picture', 'Image', 'top', 'https://evil.invalid/a.png'],
    ['file in a frame', 'Document', 'inner', 'file:///etc/hosts'], ['own page again', 'Document', 'top', params.url]]) {
    ws.send(JSON.stringify({ method: 'Fetch.requestPaused', sessionId: 's', params: { requestId, resourceType, frameId, request: { url } } }));
  }
}));
`);
  chmodSync(bin, 0o755);
  return { bin, seen: () => { try { return JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')); } catch { return null; } } };
}

const OUTPUTS = {
  picture: (chrome, { design }) => createThumbs({ chrome: () => chrome }).ensure(design),
  pdf: async (chrome, o) => (await printDesignPdf({ ...o, chrome })).cleanup(),
  mp4: async (chrome, { design }) => {
    const films = createFilmExports({ chrome: () => chrome, ffmpeg: () => 'no-ffmpeg' });
    await films.start(design);
    await films.idle();
    assert.equal(films.status(design.id).state, 'failed');
  },
};
const SAFE_SOURCE = /^('none'|'unsafe-inline'|'nonce-[\w-]+'|data:|blob:)$/;

test('a design that Worca opens in its own Chrome can load nothing: small picture, PDF, film', { skip: process.platform === 'win32' && 'the stand-in Chrome is a script' }, async () => {
  assert.deepEqual(EXPORT_FORMATS.filter((f) => !['html', 'zip', 'project'].includes(f) && !OUTPUTS[f]), [], 'an export that opens Chrome belongs in OUTPUTS');
  const rows = [...DESIGN_KINDS.map((kind) => ['picture', kind]), ...PDF_KINDS.map((kind) => ['pdf', kind]), ['mp4', 'video']];
  await checkRows(rows.map(([output, kind]) => ({ name: `${output} of a ${kind}`, run: async () => {
    const chrome = standInChrome();
    await OUTPUTS[output](chrome.bin, await hostileDesign(kind));
    const { args, html, asked } = await waitFor(chrome.seen);
    assert.ok(args.includes('--host-resolver-rules=MAP * ~NOTFOUND') && !args.some((a) => /allow-file-access|disable-web-security/.test(a)), args.join(' '));

    const policy = /^\s*<!doctype[^>]*><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="([^"]*)">/i.exec(html)?.[1];
    assert.ok(policy, `the first thing in the page is its rule: ${html.slice(0, 200)}`);
    const rule = Object.fromEntries(policy.split('; ').map((d) => { const [name, ...from] = d.split(' '); return [name, from]; }));
    for (const name of ['default-src', 'connect-src', 'frame-src', 'object-src', 'form-action', 'base-uri']) assert.deepEqual(rule[name], ["'none'"], name);
    assert.deepEqual(Object.values(rule).flat().filter((from) => !SAFE_SOURCE.test(from)), []);

    const { document } = new JSDOM(html).window;
    assert.ok(document.querySelector('p'), 'the design itself is there');
    if (output === 'mp4') {
      assert.deepEqual(asked, [['Fetch.enable', null], ['Fetch.continueRequest', 'own page'], ['Fetch.failRequest', 'picture'],
        ['Fetch.failRequest', 'file in a frame'], ['Fetch.failRequest', 'own page again']]);
    } else {
      assert.equal(html.includes('DESIGNJS'), false);
      assert.deepEqual([...document.querySelectorAll('link, iframe, object, base, [http-equiv=refresh]')].map((e) => e.outerHTML), []);
    }
  } })));
});
