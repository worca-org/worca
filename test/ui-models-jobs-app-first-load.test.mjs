// test/ui-models-jobs-app-first-load.test.mjs — the cases of test/ui-models-jobs-app.test.mjs that need a Jobs tab nobody
// has opened yet: its first read picks the harness it shows and brings the broker's locks, and its lists start folded. The
// tab keeps all of it for the session, so each row loads the app itself; they are the rows of one test, so the file stays
// one booting test.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { installAppDom } from './helpers/app-dom.mjs';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { settle } from './helpers/wait.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { ENGINE_NAMES, engineLabel } from '../src/shared/engine-switch.mjs';

// Release each booted window after its test (see test/helpers/jsdom-release.mjs).
const trackDom = useDomRelease(afterEach);
const page = readIndexHtml().replace('<html lang="en" data-theme="system">', '<html lang="en" data-theme="system" data-level="expert">');
const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const ALL_READY = ENGINE_NAMES.map((name) => ({ name, label: engineLabel(name), ready: true }));
const GEMINI_LOCKED = ENGINE_NAMES.map((name) => ({ name, label: engineLabel(name), ready: name !== 'gemini',
  ...(name === 'gemini' ? { reason: 'Off while the credential broker is on', broker: true } : {}) }));

/** The app loaded on `hash`. `runEngine`: the settings' default harness. `engines`: the GET /api/engines rows.
 *  `models`: the GET /api/models answer. `steps`: the steps GET /api/config lists. */
async function boot({ hash = 'models/jobs', runEngine = null, engines = ALL_READY, models = { status: 200, body: { models: [], predefined: [], efforts: [] } }, steps = null } = {}) {
  const { window } = trackDom(new JSDOM(page, { url: `http://localhost:4317/#${hash}` }));
  const { wsBox } = installAppDom(window);
  const bodies = { '/api/settings': { runEngine }, '/api/engines': { engines }, '/api/providers': {}, '/api/projects': { projects: [] }, ...(steps && { '/api/config': { models: [], steps } }) };
  window.fetch = (url) => {
    const path = String(url).split('?')[0];
    const { status, body } = path === '/api/models' ? models : { status: 200, body: bodies[path] || { config: { steps: {}, customModels: [] }, models: [], efforts: [] } };
    return Promise.resolve({ ok: status < 400, status, json: async () => body });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
  }
  await import(`${pathToFileURL(appPath).href}?b=${Date.now()}_${Math.random()}`);
  await settle(window, 1);
  wsBox.ws.dispatch('open', {});
  await settle(window, 8);
  return window.document;
}
const pressed = (doc) => doc.querySelector('#jobs-root .mdl-hx [aria-pressed="true"]')?.dataset.engine;
const deepTile = (doc, engine) => doc.querySelector(`#jobs-roles .mdl-tile[data-setting="models.${engine}.roles.deep"]`);
const geminiTile = (doc) => doc.querySelector('#jobs-root .mdl-hx [data-engine="gemini"]');

test('the first Jobs read: the harness it opens on, the lists it folds and the broker locks it brings', async () => {
  await checkRows([
    { name: 'no default harness: Claude Code', run: async () => {
      const doc = await boot();
      assert.equal(pressed(doc), 'claude');
      assert.equal(geminiTile(doc).disabled, false, 'no lock in the answer: no tile is off');
    } },
    { name: 'the steps and the helper jobs start folded', run: async () => {
      const doc = await boot({ steps: [{ key: 'planner', label: 'Plan' }] });
      assert.deepEqual(['steps', 'helpers'].map((k) => doc.querySelector(`#jobs-${k} .mdl-show-all`)?.textContent), ['Show all', 'Show all']);
    } },
    { name: 'a Codex default opens the tab on OpenAI Codex, its roles drawn', run: async () => {
      const doc = await boot({ runEngine: 'codex' });
      assert.equal(pressed(doc), 'codex');
      assert.ok(deepTile(doc, 'codex'));
      assert.equal(deepTile(doc, 'claude'), null);
    } },
    { name: 'an address naming its harness wins over the default', run: async () => {
      const doc = await boot({ hash: 'models/jobs/helpers/claude', runEngine: 'codex' });
      assert.equal(pressed(doc), 'claude');
      assert.ok(doc.getElementById('jobs-helpers').classList.contains('is-found'), 'and its Helper jobs card is flashed');
    } },
    { name: 'a locked default harness gives way to Claude Code', run: async () => {
      const doc = await boot({ runEngine: 'gemini', engines: GEMINI_LOCKED });
      assert.equal(pressed(doc), 'claude');
      assert.ok(deepTile(doc, 'claude'), 'the roles drawn are Claude Code\'s');
      assert.equal(deepTile(doc, 'gemini'), null);
    } },
    { name: 'no readiness list in the first answer: the tab is drawn and claims nothing', run: async () => {
      const doc = await boot({ engines: null });
      assert.ok(deepTile(doc, 'claude'));
      assert.equal(doc.querySelector('#jobs-root .mdl-jobs-reason').textContent, '');
    } },
    { name: 'the tab\'s own read brings the locks, also when the Catalogue never drew (its read failed)', run: async () => {
      const doc = await boot({ engines: GEMINI_LOCKED, models: { status: 500, body: { error: 'boom' } } });
      assert.equal(geminiTile(doc).disabled, true);
    } },
  ]);
});
