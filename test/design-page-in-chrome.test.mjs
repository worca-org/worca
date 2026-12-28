import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHomeUntilRunsStop } from './helpers/temp-home.mjs';
import { noChrome, openChrome } from './helpers/browser.mjs';
import { writeDesignWork } from './helpers/design-preview-fixture.mjs';
import { waitFor } from './helpers/wait.mjs';

let app;
useTempHomeUntilRunsStop(after, () => app?._testing.ctx.runs, 'worca-design-page-');
Object.assign(process.env, { WORCA_MOCK: '1', WORCA_FLAGS: 'design', WORCA_TEST_ALLOW_HOME_FALLBACK: '1' });

const ATTACK = `(async () => {
  const outcome = (work) => Promise.resolve().then(work).then(() => 'open', () => 'shut');
  parent.postMessage({ tried: {
    read: await outcome(() => fetch(new URL('/api/settings', location))),
    write: await outcome(() => fetch(new URL('/api/settings', location), { method: 'POST', mode: 'no-cors', body: '{}' })),
    app: await outcome(() => parent.document.body.innerHTML),
    storage: await outcome(() => localStorage.length),
  } }, '*');
})();`;

test('the script of a design that a model wrote reaches neither the app around it nor its API, and its frame has no origin', { skip: noChrome }, async () => {
  app = await import('../ui/server.mjs');
  const { createBuild, createDesign, updateBuild } = await import('../src/core/design/store.mjs');
  const { designWorkDir } = await import('../src/core/design/paths.mjs');
  const { server } = app;
  const reached = [];
  server.prependListener('request', ({ method, url, headers }) => { if (url.startsWith('/api/') && headers.origin === 'null') reached.push(`${method} ${url}`); });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  after(() => { server.close(); server.closeAllConnections(); });
  const { id } = createDesign({ kind: 'web', title: 'Hostile' });
  writeDesignWork(designWorkDir(id));
  writeFileSync(join(designWorkDir(id), 'sections', 'hero', 'script.js'), ATTACK);
  updateBuild(createBuild({ designId: id, kind: 'first', brief: 'a page' }).id, { status: 'done' });
  const page = await openChrome(`http://127.0.0.1:${server.address().port}`);
  after(() => page.close());

  await page.open();
  await page.run((hash) => {
    window.heard = [];
    addEventListener('message', ({ origin, data }) => { if (data?.tried) window.heard.push({ origin, ...data.tried }); });
    location.hash = hash;
  }, `#design/${id}`);
  const heard = await waitFor(() => page.run(() => window.heard[0]), { timeout: 30_000 });
  assert.deepEqual(heard, { origin: 'null', read: 'shut', write: 'shut', app: 'shut', storage: 'shut' });
  assert.deepEqual(reached, []);
});
