import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { appServer } from './helpers/app-server.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRIDGE_MARKER } from '../src/core/design/assemble.mjs';
import { designWorkDir } from '../src/core/design/paths.mjs';
import { createDesign } from '../src/core/design/store.mjs';
import { useDesignEnv } from './helpers/design-fixture.mjs';
import { writeDesignWork } from './helpers/design-preview-fixture.mjs';

let srv, port, id;

delete process.env.WORCA_DESIGN_PREVIEW_INLINE;

after(async () => { if (srv) await new Promise((r) => srv.close(r)); });
useDesignEnv(after);

before(async () => {
  id = createDesign({ kind: 'web' }).id;
  writeDesignWork(designWorkDir(id));
  writeFileSync(join(designWorkDir(id), 'assets', 'logo.png'), 'PNG-logo');
  writeFileSync(join(designWorkDir(id), 'sections', 'hero', 'index.html'), '<section data-section="hero"><h1>Ship</h1><img src="assets/logo.png" alt=""></section>');
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});

function req(method, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    r.end();
  });
}

test('the token route answers Origin: null, with the real doc', async () => {
  const { json: { base } } = await req('POST', `/api/design/${id}/preview-token`);
  const r = await req('GET', `${base}/build/`, { origin: 'null' });
  assert.equal(r.status, 200);
  assert.match(r.headers['content-security-policy'], /^sandbox allow-scripts; default-src 'none'; script-src 'nonce-/);
  assert.equal(r.headers['access-control-allow-origin'], '*');
  assert.ok(r.text.includes(BRIDGE_MARKER));
});
test('Origin: null stays refused on every other route, even holding a valid token', async () => {
  const { json: { base } } = await req('POST', `/api/design/${id}/preview-token`);
  const tok = base.split('/').pop();
  const OTHER = [['GET', '/'], ['GET', '/index.html'], ['GET', '/design/'], ['GET', '/style.css'], ['GET', '/api/health'], ['GET', '/api/flags'], ['GET', '/api/runs'],
    ['GET', '/api/design'], ['GET', `/api/design/${id}`], ['POST', `/api/design/${id}/preview-token`], ['GET', `/api/runs?token=${tok}`],
    ['GET', `/design-previewx/${tok}/build/`], ['GET', `/design-preview-x/${tok}/build/`], ['GET', '/vendor/dompurify/purify.es.mjs']];
  for (const [m, p] of OTHER) assert.equal((await req(m, p, { origin: 'null' })).status, 403, `${m} ${p}`);
});
